import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { sendReviewCommand } from './skillhub-cloud/review-control.ts';

test('审查：真实ZIP与重算摘要一致仍须验证内容清单；未知tmp不能被排除',async()=>{
  const f=await fixture(true);
  const active=await serve(f.env,false,true);
  const token=await active.login();
  const saved=await prepareSkillHubRecovery({fetch,request:active.request,origin:active.base,token:token.accessToken,dataDir:path.join(f.data,'skillhub'),releaseDir:release});
  await active.runtime.close();
  const filename=path.join(f.data,'skillhub/state.json');
  const state=JSON.parse(await fs.readFile(filename,'utf8'));
  const original=await fs.readFile(path.join(f.data,'skillhub/objects',saved.uploadId+'.zip'));
  const zip=new JSZip(); zip.file('SKILL.md',`---\nname: ${saved.slug}\ndescription: 合成内容\n---\n内容已变更\n`);
  const changed=await zip.generateAsync({type:'nodebuffer'});
  for(const [kind,bytes] of [['valid-changed',changed],['not-zip',Buffer.alloc(original.length)]] as const){
    const edited=structuredClone(state);
    const content=edited.releases.find((row:{id:string})=>row.id===saved.releaseId).package;
    content.sizeBytes=bytes.length; content.zipSha256=createHash('sha256').update(bytes).digest('hex');
    await fs.writeFile(filename,JSON.stringify(edited));
    await fs.writeFile(path.join(f.data,'skillhub/objects',saved.uploadId+'.zip'),bytes);
    const output=path.join(f.root,kind);
    if(kind==='valid-changed') await expect(f.create(output)).rejects.toThrow('SKILLHUB_BACKUP_MANIFEST_MISMATCH');
    else await expect(f.create(output)).rejects.toThrow();
    await missing(path.join(output,'COMPLETE')); await sourceUnlocked(f.data);
  }
  await fs.writeFile(filename,JSON.stringify(state));
  await fs.writeFile(path.join(f.data,'skillhub/objects',saved.uploadId+'.zip'),original);
  await fs.writeFile(path.join(f.data,'skillhub/operator.tmp'),'SYNTHETIC unknown');
  await expect(f.create(path.join(f.root,'unknown-tmp'))).rejects.toThrow('INVALID_SKILLHUB_BACKUP_PATHS');
  await sourceUnlocked(f.data);
},25000);

test('审查：全新目标不能推断快照后撤回，旧票据失效不等于安全决定恢复',async()=>{
  const f=await fixture(true);
  const active=await serve(f.env,false,true);
  const token=await active.login();
  const saved=await prepareSkillHubRecovery({fetch,request:active.request,origin:active.base,token:token.accessToken,dataDir:path.join(f.data,'skillhub'),releaseDir:release});
  await active.runtime.close(); await f.create();
  const current=await serve(f.env,false,true);
  const socket=path.join(f.data,'skillhub/review.sock');
  const inspected=await sendReviewCommand(socket,{action:'inspect',releaseId:saved.releaseId}) as {revision:number};
  await sendReviewCommand(socket,{action:'review',releaseId:saved.releaseId,expectedRevision:inspected.revision,decision:'revoked',actor:'synthetic-audit',reason:'快照之后合成撤回'});
  await current.runtime.close();
  await f.restore();
  const source=JSON.parse(await fs.readFile(path.join(f.data,'skillhub/state.json'),'utf8'));
  const target=JSON.parse(await fs.readFile(path.join(f.target,'data/skillhub/state.json'),'utf8'));
  expect(source.releases.find((row:{id:string})=>row.id===saved.releaseId).status).toBe('revoked');
  expect(target.releases.find((row:{id:string})=>row.id===saved.releaseId).status).toBe('approved');
  const restored=await serve(parseEnv(await fs.readFile(path.join(f.target,'config/account.env'),'utf8')),false,true);
  const renewed=await restored.login();
  await verifySkillHubRecovery({saved,fetch,request:restored.request,origin:restored.base,token:renewed.accessToken});
},25000);
