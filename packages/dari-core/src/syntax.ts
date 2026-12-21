export type Node = {k:string;at:number;end?:number;sourceStart?:number;[key:string]:any};
export type Token = {text:string;at:number;kind:string};
export type ModelLocation={source:string;start:{offset:number;line?:number;column?:number};end:{offset:number;line?:number;column?:number}};
export type FaultDetails={end?:number;related?:ModelLocation[];code?:string;asset?:string;expression?:string;reason?:string;suggestion?:string;stage?:'syntax'|'type'|'model'|'runtime'};
export class Fault extends Error {
 at:number;line?:number;column?:number;details:FaultDetails;
 constructor(message:string,at:number,details:FaultDetails={}){super(message);this.at=at;this.details=details;}
 locate(source:string){if(this.line!==undefined)return this;const prefix=source.slice(0,this.at);this.line=prefix.split('\n').length;this.column=this.at-(prefix.lastIndexOf('\n')+1)+1;this.message='L'+this.line+':'+this.column+': '+this.message;return this;}
}
export function tokenize(source:string):Token[]{
 const ts:Token[]=[];const re=/\s+|#[^\n]*|"(?:\\.|[^"\\])*"|\d+(?:\.\d+)?|[A-Za-z_][A-Za-z_0-9]*|::|\|>|->|==|!=|<=|>=|&&|\|\||[{}()[\],;:.$?=<>!&+*/%-]/gy;
 let offset=0;while(offset<source.length){re.lastIndex=offset;const m=re.exec(source);if(!m){if(source[offset]==='"')throw new Fault('Unterminated string literal',offset,{code:'unterminated-string',stage:'syntax',suggestion:'请补全缺失的双引号 "，字符串不能直接换行；如需换行请使用 \\n。'});throw new Fault('Unexpected character',offset,{stage:'syntax'});}offset=re.lastIndex;const text=m[0];if(/^\s|^#/.test(text))continue;ts.push({text,at:m.index,kind:text[0]==='"'?'string':/^\d/.test(text)?'number':/^[A-Za-z_]/.test(text)?'id':'symbol'});}ts.push({text:'<eof>',at:source.length,kind:'end'});
 return ts;
}
function decodeString(t:Token):string{
 for(let i=1;i<t.text.length-1;i++){
  const ch=t.text.charCodeAt(i);
  if(ch===0x0a||ch===0x0d)throw new Fault('String literal cannot span multiple lines',t.at+i,{code:'multiline-string',end:t.at+t.text.length,stage:'syntax',suggestion:'字符串不能直接换行，请改写为单行，或在需要换行处使用 \\n。'});
  if(ch<0x20)throw new Fault('Unescaped control character in string literal',t.at+i,{code:'invalid-string-control',end:t.at+i+1,stage:'syntax',suggestion:'字符串中不能包含未转义的控制字符（如制表符请写 \\t，换行请写 \\n）。'});
 }
 try{return JSON.parse(t.text);}catch{
  let badAt=t.at;
  for(let i=1;i<t.text.length-1;i++){
   if(t.text[i]!=='\\')continue;
   const next=t.text[i+1];
   if(next&&'"\\/bfnrt'.includes(next)){i++;continue;}
   if(next==='u'&&/^[0-9a-fA-F]{4}$/.test(t.text.slice(i+2,i+6))){i+=5;continue;}
   badAt=t.at+i;break;
  }
  throw new Fault('Invalid escape sequence in string literal',badAt,{code:'invalid-string-escape',end:t.at+t.text.length,stage:'syntax',suggestion:'合法转义仅支持 \\"、\\\\、\\/、\\b、\\f、\\n、\\r、\\t 与 \\uXXXX（单引号 \' 无需转义）。'});
 }
}
function decodeNumber(t:Token):number{
 const value=Number(t.text);
 if(!Number.isFinite(value))throw new Fault('Number literal is out of range',t.at,{code:'invalid-number',end:t.at+t.text.length,stage:'syntax'});
 return value;
}
export function parse(source:string,findings?:Fault[]):Node[]{
 const ts=tokenize(source);
 let pos=0;const peek=()=>ts[pos].text;const take=()=>ts[pos++];const is=(v:string)=>peek()===v;const eat=(v:string)=>is(v)?(take(),true):false;const need=(v:string)=>{if(!eat(v))throw new Fault('Expected '+v+', got '+peek(),ts[pos].at);};const ident=()=>{const t=take();if(t.kind!=='id')throw new Fault('Expected identifier',t.at);return t.text;};
 const object=()=>{const at=ts[pos].at;need('{');const fields:Node[]=[];while(!is('}')){const t=take();if(!['id','string'].includes(t.kind))throw new Fault('Expected field name',t.at);const name=t.kind==='string'?decodeString(t):t.text;const value=eat(':')?expr():{k:'ref',path:[name],at:t.at,end:t.at+t.text.length};fields.push({k:'field',name,value,keyEnd:t.at+t.text.length,at:t.at});if(!eat(','))break;}need('}');return{k:'object',fields,at};};
 const list=(end:string,read:()=>Node)=>{const items:Node[]=[];while(!is(end)){items.push(read());if(!eat(','))break;}need(end);return items;};
 function type():Node{let t=typeAtom();while(eat('&'))t={k:'intersect',left:t,right:typeAtom(),at:t.at};return t;}
 function typeAtom():Node{const at=ts[pos].at;let name=ident();while(eat('::'))name+='::'+ident();if(!eat('('))return{k:'type',name,at};if(name==='Schema'){const fields:Node[]=[];need('{');while(!is('}')){const f=take();if(!['id','string'].includes(f.kind))throw new Fault('Expected schema field',f.at);need(':');fields.push({k:'field',name:f.kind==='string'?decodeString(f):f.text,value:type(),at:f.at});if(!eat(','))break;}need('}');need(')');return{k:'schema',fields,at};}const inner=type();need(')');return{k:'type',name,inner,at};}
 const precedence:Record<string,number>={'||':1,'&&':2,'==':3,'!=':3,'in':3,'not_in':3,'<':4,'>':4,'<=':4,'>=':4,'+':5,'-':5,'*':6,'/':6,'%':6};
 function expr(min=0,plan=false):Node{
  let n=atom();
  while(true){
   if(precedence[peek()]!==undefined&&precedence[peek()]>=min){
    const op=take().text;
    n={k:'binary',op,left:n,right:expr(precedence[op]+1),at:n.at,sourceStart:n.sourceStart??n.at};
    continue;
   }
   if(min!==0||!is('|>')||ts[pos+2]?.text!=='(')break;
   const next=ts[pos+1]?.text;
   if(!['unwrap_or','or'].includes(next)&&(plan||n.k!=='ref'||!['into_opt','into_one'].includes(next)))break;
   take();const operator=take();need('(');
   const args=list(')',()=>expr());
   if(['into_opt','into_one'].includes(operator.text)){
    if(args.length)throw new Fault(operator.text+' accepts no arguments',operator.at);
    n={k:'call',name:operator.text,args:[n],at:operator.at,sourceStart:n.sourceStart??n.at};
    continue;
   }
   if(args.length!==1)throw new Fault(operator.text+' requires one fallback after |>',operator.at);
   n={k:'call',name:operator.text,args:[n,args[0]],at:operator.at,sourceStart:n.sourceStart??n.at};
  }
  n.end??=ts[pos-1].at+ts[pos-1].text.length;
  return n;
 }
 function pipelineExpr(plan=false):Node{
  const start=expr(0,plan),steps:Node[]=[];
  while(eat('|>')){
   const step=expr();
   if(step.k!=='call')throw new Fault('Pipeline step requires a built-in operation',step.at);
   steps.push(step);
  }
  if(!steps.length)return start;
  return {k:'pipeline',start,steps,at:start.at,sourceStart:start.sourceStart??start.at,end:ts[pos-1].at+ts[pos-1].text.length};
 }
 function bindingArg():Node{
  const value=expr();
  if(eat('as')){
   const nameAt=ts[pos].at,name=ident();
   return {k:'bind',value,name,nameAt,at:value.at,sourceStart:value.sourceStart??value.at,end:ts[pos-1].at+ts[pos-1].text.length};
  }
  return value;
 }
 function atom():Node{
  const start=ts[pos].at;
  let value=primary();
  while(is('.')||is('->')){
   if(eat('->')){
    const arrow=ts[pos-1],roleAt=ts[pos].at,role=ident();
    value={k:'nav',base:value,role,roleAt,at:arrow.at,sourceStart:start,end:ts[pos-1].at+ts[pos-1].text.length};
    continue;
   }
   take();
   const member=take();
   if(member.kind!=='id')throw new Fault('Expected field or postfix macro name',member.at);
   if(eat('!')){
    if(member.text==='as')throw new Fault('.as!() has been removed; bind nodes directly with "... as name" in from/connect/exists',member.at,{
     code:'removed-as-postfix',
     suggestion:'在 from(Dataset as x)、connect(x->role as y) 或 exists(x->role as y, ...) 中用 as 绑定图节点，project 后直接用 $.列名。'
    });
    if(!['lookup','convert'].includes(member.text))throw new Fault('Unknown postfix macro '+member.text,member.at);
    need('(');
    value={k:'call',name:member.text==='convert'?'convert!':member.text,args:[value,...list(')',()=>expr())],at:member.at};
   }else{
    value={k:'field',base:value,field:member.text,at:member.at};
   }
  }
  value.sourceStart??=start;
  value.end??=ts[pos-1].at+ts[pos-1].text.length;
  return value;
 }
 function primary():Node{const value=primaryValue();value.end??=ts[pos-1].at+ts[pos-1].text.length;return value;}
 function unionArguments(allowPipelineBranches=false):Node[]{
  const symbol=():Node=>{
   const at=ts[pos].at;
   let name=ident();
   while(eat('::'))name+='::'+ident();
   return {k:'ref',path:[name],at,end:ts[pos-1].at+ts[pos-1].text.length};
  };
  const base=symbol(),traits:Node[]=[];
  while(eat('+')){
   const optional=eat('?');
   traits.push({...symbol(),optional});
  }
  need(',');
  let selection:Node;
  if(allowPipelineBranches&&is('[')){
   const arrAt=take().at;
   const items=list(']',()=>pipelineExpr(true));
   let node:Node={k:'array',items,at:arrAt,end:ts[pos-1].at+ts[pos-1].text.length};
   if(eat('as')){
    const nameAt=ts[pos].at,name=ident();
    node={k:'bind',value:node,name,nameAt,at:arrAt,end:ts[pos-1].at+ts[pos-1].text.length};
   }
   selection=node;
  }else{
   selection=bindingArg();
  }
  eat(',');need(')');
  return [{...base,traits},selection];
 }
 function primaryValue():Node{const t=ts[pos];if(eat('$')){if(eat('->')){const arrow=ts[pos-1],roleAt=ts[pos].at,role=ident();return{k:'nav',base:{k:'current',at:t.at,end:t.at+1},role,roleAt,at:arrow.at,sourceStart:t.at};}need('.');const segment=()=>{const key=ident();return key+(eat('?')?'?':'');};const path=[segment()];while(is('.')&&ts[pos+2]?.text!=='!'){take();path.push(segment());}return{k:'projection',path,at:t.at};}if(eat('-')||eat('!'))return{k:'unary',op:t.text,value:atom(),at:t.at};if(t.kind==='string'||t.kind==='number'){take();return{k:'literal',value:t.kind==='string'?decodeString(t):decodeNumber(t),literal:t.kind==='number'?(t.text.includes('.')?'Float':'Int'):'String',at:t.at};}if(eat('True'))return{k:'literal',value:true,literal:'Bool',at:t.at};if(eat('False'))return{k:'literal',value:false,literal:'Bool',at:t.at};if(eat('None'))return{k:'literal',value:null,literal:'None',at:t.at};if(is('{'))return object();if(eat('['))return{k:'array',items:list(']',()=>expr()),at:t.at};if(eat('(')){const v=expr();need(')');return v;}if(eat('do')){need('{');const bindings:Node[]=[];while(eat('let')){const at=ts[pos].at,name=ident();need('=');const value=expr();need(';');bindings.push({k:'let',name,value,at});}const result=expr();eat(';');need('}');return{k:'do',bindings,result,at:t.at};}let name=ident();while(eat('::'))name+='::'+ident();if((name==='query'||name==='query_remote')&&is('{'))throw new Fault('Use query! { ... } for model acquisition',t.at);if(eat('!')){if(['lookup','from_union','union_all','convert'].includes(name)){need('(');return{k:'call',name:name==='lookup'?name:name+'!',args:name==='lookup'||name==='convert'?list(')',()=>expr()):unionArguments(name==='union_all'),at:t.at};}if(['from','connect','exists'].includes(name))throw new Fault(name+' does not use !; write '+name+'(...)',t.at,{code:'unexpected-bang',suggestion:'去掉 !，直接写 '+name+'(...)'});if(name==='query')return query(t.at);if(name==='query_remote')throw new Fault('query_remote! has been renamed to query!; use query! { ... }',t.at,{code:'renamed-query-macro',suggestion:'将 query_remote! { ... } 改为 query! { ... }。'});if(name==='context'){const selection=object();return{k:'context',fields:selection.fields,at:t.at};}if(name==='time_context'||name==='tz_context')throw new Fault('Use context! { now: Context::Now, tz: Context::ClientTz }',t.at);if(name==='tree'){need('{');const root=treeNode();need('}');return{k:'tree',root,at:t.at};}throw new Fault('Unknown macro '+name,t.at);}if(['context','time_context','query','query_remote'].includes(name)&&is('('))throw new Fault('Use '+(name!=='query'&&name!=='query_remote'?'context! { now: Context::Now }':'query! { ... }')+' for acquisition',t.at);if(['unwrap_or','or'].includes(name)&&is('('))throw new Fault('Use value |> '+name+'(fallback)',t.at);if(name==='cast_as'&&is('('))throw new Fault('Use union_all!(Type, [branches]) to align branches',t.at);if(eat('(')){if(['from','connect','exists'].includes(name))return{k:'call',name,args:list(')',bindingArg),at:t.at};if(['allow_none','deny_none'].includes(name))return{k:'call',name,args:list(')',()=>{const inner=expr();if(is('as'))throw new Fault('Put "as ident" outside '+name+'(...), e.g. connect('+name+'(x->role) as peer)',ts[pos].at,{code:'as-inside-policy',suggestion:'把 as 绑定写在 '+name+'(...) 外面：connect('+name+'(x->role) as alias)'});return inner;}),at:t.at};if(name==='pair')return{k:'call',name,args:list(')',()=>pipelineExpr(true)),at:t.at};return{k:'call',name,args:list(')',()=>expr()),at:t.at};}const path:any[]=[name];while(true){if((is('.')&&ts[pos+2]?.text==='!')||is('->'))break;else if(eat('.'))path.push(ident());else if(is('[')&&ts[pos+1]?.kind==='number'&&ts[pos+2]?.text===']'){take();const key=take();if(key.kind!=='number'||!Number.isSafeInteger(Number(key.text)))throw new Fault('Array index must be a static nonnegative integer',key.at);path.push(Number(key.text));need(']');}else break;}return{k:'ref',path,at:t.at};}
 function query(at:number):Node{need('{');if(is('let'))throw new Fault('let is no longer allowed inside query!',ts[pos].at,{code:'removed-query-let',suggestion:'query! 内不再使用 let；图节点用 from(... as x) / connect(x->role as y) / exists(x->role as y, ...) 绑定，project 后使用 $.列名，可复用的子查询提到顶层 data 声明。'});const body=pipelineExpr(true);eat(';');if(is('let'))throw new Fault('let is no longer allowed inside query!',ts[pos].at,{code:'removed-query-let'});need('}');if(body.k==='pipeline')return{k:'query',bindings:[],start:body.start,steps:body.steps,at};return{k:'query',bindings:[],start:body,steps:[],at};}
 function children():Node[]{need('[');const result:Node[]=[];while(!is(']')){result.push(is('if')?condition():ts[pos].kind==='string'?expr():treeNode());if(!eat(','))break;}need(']');return result;}
 function condition():Node{const at=take().at;if(eat('let')){need('Some');need('(');const name=ident();need(')');need('=');const test=expr(),yes=children();need('else');const no=children();return{k:'iflet',name,test,yes,no,at};}const test=expr();const yes=children();need('else');const no=children();return{k:'if',test,yes,no,at};}
 function report(error:unknown){if(!(error instanceof Fault)||!findings)throw error;findings.push(error);}
 function skipAttributes(open:number){let depth=0;for(let i=open;i<ts.length;i++){if(ts[i].text==='(')depth++;else if(ts[i].text===')'&&--depth===0){pos=i+1;return true;}}return false;}
 function nextDeclaration(start:number){
  const stack:string[]=[];const closes:Record<string,string>={')':'(',']':'[','}':'{'};
  for(let i=start;i<ts.length-1;i++){
   const text=ts[i].text;
   if(i>start&&['data','report','answer','type','interaction'].includes(text)&&(ts[i-1].text===';'||source.slice(ts[i-1].at+ts[i-1].text.length,ts[i].at).includes('\n'))){pos=i;return;}
   if(['(','[','{'].includes(text))stack.push(text);else if(closes[text]===stack.at(-1))stack.pop();
   if(text===';'&&!stack.length){pos=i+1;return;}
  }
  pos=ts.length-1;
 }
 function treeNode():Node{
  const t=ts[pos],name=ident(),attrs:Node[]=[];let invalid=false;
  if(is('(')){
   const open=pos;
   try{take();while(!is(')')){const a=take();if(a.kind!=='id')throw new Fault('Expected attribute name',a.at);if(is(':'))throw new Fault('Node attributes use "=", not ":"; write '+name+'('+a.text+' = ...)',ts[pos].at);need('=');const start=ts[pos].at,value=expr(),end=ts[pos-1];attrs.push({k:'field',name:a.text,value,sourceText:source.slice(start,end.at+end.text.length),at:a.at});if(!eat(','))break;}need(')');}
   catch(error){if(!findings||!(error instanceof Fault)||!skipAttributes(open))throw error;report(error);attrs.length=0;invalid=true;}
  }
  const nodes=is('[')?children():[];return{k:'element',name,attrs,children:nodes,invalid,at:t.at};
 }
 function interaction():Node{
  const at=take().at,rules:Node[]=[];
  need('!');need('{');
  do{
   const ruleAt=ts[pos].at;
   need('on');const sourceAt=ts[pos].at,source=ident();
   need('.');const fieldAt=ts[pos].at,field=ident();
   const view=eat('in')?ident():undefined;
   need('{');
   do{
    const kind=ident();
    if(!['drill_down','filter','open_profile','navigate','action','drill_path'].includes(kind))
     throw new Fault('Unknown interaction '+kind,ts[pos-1].at);
    need('(');
    const symbol=()=>{let name=ident();while(eat('::'))name+='::'+ident();return name;};
    if(kind==='drill_down'||kind==='drill_path'){need('by');need(':');}
    if(kind==='filter'){need('target');need(':');}
    if(kind==='navigate'){need('to');need(':');}
    const targetAt=ts[pos].at;
    let target='',targetField,via,mode;
    const path:string[]=[];
    if(kind==='drill_path'){
     need('[');do{path.push(symbol());}while(eat(','));need(']');target=path[0];
    }else if(kind!=='open_profile')target=symbol();
    if(kind==='filter'){need('.');targetField=ident();}
    const targetEnd=ts[pos-1].at+ts[pos-1].text.length;
    if(kind==='navigate'){need(',');need('via');need(':');via=symbol();}
    if(kind==='open_profile'?!is(')'):eat(',')){
     need('mode');need(':');mode=ident();
     if(!['prefer','only','off'].includes(mode))throw new Fault('Expected prefer, only or off',ts[pos-1].at);
    }
    need(')');need(';');
    rules.push({k:kind,source,field,view,target,targetField,via,mode,path,sourceAt,fieldAt,targetAt,targetEnd,at:ruleAt,end:ts[pos-1].at+1});
   }while(!is('}'));
   need('}');
  }while(is('on'));
  need('}');eat(';');
  return {k:'interaction',rules,at,end:ts[pos-1].at+1};
 }
 const declarations:Node[]=[];
 while(!is('<eof>')){
  const start=pos;let name:string|undefined;
  try{
   if(is('interaction')){declarations.push(interaction());continue;}
   const t=take();if(!['type','data','report','answer'].includes(t.text))throw new Fault('Use type, data, report, answer or interaction! declarations',t.at);name=t.text==='answer'?'answer':ident();const annotation=t.text==='data'&&eat(':')?type():undefined;if(t.text==='answer'&&is('='))throw new Fault('Use answer tree! { Answer [...] }; without =',ts[pos].at);if(t.text!=='answer')need('=');if(t.text==='type'&&is('enum')&&ts[pos+1]?.text==='{')throw new Fault('Enum declarations belong to the model. Use a published Type::Variant or a type alias.',ts[pos].at);let value=t.text==='type'?type():expr();
   if(t.text==='data'&&is('|>')&&['connect'].includes(ts[pos+1]?.text)){
    const op=ts[pos+1];
    throw new Fault(op.text+' requires two plans in the same query! block',op.at,{
     code:'remote-join-scope',end:op.at+op.text.length,suggestion:'在 query! 内用 connect(deny_none(left->role), right as r) 或 connect(allow_none(right) as r) 关联顶层 data。'
    });
   }
   need(';');declarations.push({k:t.text==='type'?'type':'declaration',declarationKind:t.text,name,value,annotation,at:t.at});}
  catch(error){report(error);if(name)declarations.push({k:'invalid',name,at:ts[start].at});nextDeclaration(start);}
 }
 return declarations;
}
