import {distributionReader,type ToolExec} from '@local/dari-model';
import {vocabulary} from './ic-lexicon.ts';

export function ledgerDistribution(authorize:(scope:string,exec:ToolExec)=>Promise<string>){
  return distributionReader({
    source:'ic::NetworkDevice::SOURCE',identity:'id',root:'site',authorize,
    subject:vocabulary.nouns.network.labels,scope:/^(?:租户)?([\p{Script=Han}A-Za-z0-9]{2,64}?有限公司)/u,
    scopeQuestion:'请提供要统计的租户登记全名。',missing:'（未登记）',
    op:['分布','台数','数量','设备数'],
    glue:['的','各','每个','逐个','分别','按','和','与','及','以及','并','再','下','中','里','请','列出','展示','查看','统计','汇总','分组','拆分','看看'],
    dimensions:{
      site:{column:'s.site_id',optional:false,label:'站点 ID',total:'站点设备数',words:['站点']},
      vendor:{column:'d.manufacturer',optional:true,label:'厂商',total:'厂商设备总数',words:['厂商','制造商']},
      model:{column:'d.product_name',optional:true,label:'型号',total:'型号设备数',words:['型号','产品名称','产品型号']},
    },
    note:'按当前台账统计有站点归属的网络设备，按设备身份去重。型号取产品名称，缺失单列。同一站点同一厂商的总数请勿重复相加。',
    scopeRows:name=>{
      const value=JSON.stringify(name);
      return `let s=from(ic::Site::SOURCE);
let t=from(ic::Tenant::SOURCE);
let u=from(ic::Tenant::SOURCE);
let scoped=d |> connect(deny_none(ic::NETWORK_DEVICE_LOCATED_AT_SITE),d,s)
 |> connect(deny_none(ic::NETWORK_DEVICE_BELONGS_TO_TENANT),d,t)
 |> connect(deny_none(ic::SITE_BELONGS_TO_TENANT),s,u)
 |> filter(deny_none(t.tenant_name==${value}) && deny_none(u.tenant_name==${value}));`;
    },
  });
}
