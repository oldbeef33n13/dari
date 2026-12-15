import {inventoryDomains,inventoryQuery} from './inventory-profiles.ts';
import {siteAlarmDrill,type SiteAlarmAddress} from './site-alarm-drill.ts';
import {profileQuery} from './device-profile.ts';
import {deviceTopologyLinks,topologyQuery} from './topology-profiles.ts';
import type {Address,Backend,Display,NavDetail} from './navigation-types.ts';

// The check and execution workers must dispatch through exactly the same
// catalog. Device types are read from the model, never supplied by the UI.
export function navigationQuery(backend:Backend,selection:Address,prepare:boolean,
 {locale,context,clientTimeZoneStatus}:Display={},source?:string):NavDetail|undefined{
 const display={locale,context,clientTimeZoneStatus};
 if(selection.domain==='site-alarm-drill'){
  if(!source)throw Error('Missing originating query');
  return siteAlarmDrill(backend,selection as SiteAlarmAddress,prepare,display,source);
 }
 const {domain,id,tenant}=selection;
 if(domain==='network'||domain==='server'||domain==='storage'||domain==='pon'){
  // Preserve the original trend profile (versions, BIOS, device class,
  // location and tenant) when adding navigation to a chart drill.
  if(!tenant)throw Error('Missing trend scope');
  const original=profileQuery(backend,{domain,id,tenant},prepare,display);
  const kind={network:'NetworkDevice',server:'Server',pon:'PonElement',storage:undefined}[domain];
  const expanded=navigationQuery(backend,{domain:'device',id,tenant,kind},prepare,display);
  if(!original||!expanded)return;
  const fieldIndex=original.fields.findIndex(f=>f.label==='所属租户');
  const links=expanded.links?.map(l=>l.target.domain==='tenant'&&fieldIndex>=0?{...l,fieldIndex}:l);
  return {...original,links};
 }
 if(!inventoryDomains.includes(domain))return topologyQuery(backend,selection,prepare,display);
 const detail=inventoryQuery(backend,selection,prepare,display);
 if(selection.domain==='device'&&detail?.kind)
  detail.links=[...detail.links??[],...deviceTopologyLinks(selection.id,detail.kind)];
 return detail;
}
