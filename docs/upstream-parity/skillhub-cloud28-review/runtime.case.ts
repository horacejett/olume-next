import { vi } from 'vitest';
import { createConnection, createServer as createNetServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { sendReviewCommand } from './skillhub-cloud/review-control.ts';

async function uploadPackage(f: Awaited<ReturnType<typeof fixture>>, token: string, slug: string, visibility: 'public' | 'private') {
  const zip = new JSZip();
  zip.file('SKILL.md', `---\nname: ${slug}\ndescription: 合成审查\n---\n只读内容\n`);
  const bytes = await zip.generateAsync({type: 'nodebuffer'});
  const initialized = await (await f.request('/api/skills-hub/skills/publish/init', token, {slug, version:'1.0.0'})).json();
  const url = new URL(initialized.uploadUrl);
  expect((await f.http(url.pathname+url.search, {method:'PUT',body:bytes})).status).toBe(200);
  const committed = await f.request('/api/skills-hub/skills/publish/commit',token,{slug,version:initialized.nextVersion,ossKey:initialized.ossKey,visibility,tags:[]});
  expect(committed.status).toBe(200);
  return {receipt:await committed.json(),bytes};
}

test('审查：停机先断审核入口，再收敛慢上传并释放写锁', async()=>{
  const f=await fixture(undefined,false,undefined,{skillHub:true,pluginMarket:true});
  const pair=await f.login('alice','audit-stop');
  const init=await(await f.request('/api/skills-hub/skills/publish/init',pair.accessToken,{slug:'audit-stopping'})).json();
  const url=new URL(init.uploadUrl);
  const upload=httpRequest(f.base+url.pathname+url.search,{method:'PUT'});
  upload.on('error',()=>{});
  cleanup.push(async()=>{upload.destroy();});
  upload.write(Buffer.alloc(32,65));
  const objects=path.join(f.root,'skillhub/objects');
  await vi.waitFor(async()=>expect((await readdir(objects)).some(name=>name.endsWith('.tmp'))).toBe(true));
  const socketPath=path.join(f.root,'skillhub/review.sock');
  const review=createConnection(socketPath);
  await once(review,'connect');
  review.write('{"action":"review"');
  const reviewClosed=once(review,'close');
  const closing=f.runtime.close();
  // close 已开始但对象写入尚未收敛；根锁与 SkillHub 写锁必须仍在。
  await access(path.join(f.root,'service.lock'));
  await reviewClosed;
  await closing;
  expect(await readdir(objects)).toEqual([]);
  for(const item of ['service.lock','skillhub/.writer.lock','skillhub/review.sock','plugin-market/.writer.lock','plugin-market/review.sock'])
    await expect(access(path.join(f.root,item))).rejects.toMatchObject({code:'ENOENT'});
  const restart=await fixture(f.root,false,undefined,{skillHub:true,pluginMarket:true});
  expect((await restart.http('/healthz')).status).toBe(200);
});

test('审查：SkillHub审核socket启动冲突清理本次所有锁，保留已有socket', async()=>{
  const root=await mkdtemp('/tmp/olume-audit-start-');
  cleanup.push(()=>rm(root,{recursive:true,force:true}));
  await mkdir(path.join(root,'skillhub'),{mode:0o700});
  const socketPath=path.join(root,'skillhub/review.sock');
  const occupied=createNetServer(); occupied.listen(socketPath); await once(occupied,'listening');
  cleanup.push(()=>new Promise<void>(resolve=>occupied.close(()=>resolve())));
  await expect(fixture(root,false,undefined,{skillHub:true,pluginMarket:true})).rejects.toMatchObject({code:'EADDRINUSE'});
  for(const item of ['service.lock','companions/.writer.lock','companions/objects/.writer.lock','plugin-market/.writer.lock','plugin-market/review.sock','skillhub/.writer.lock'])
    await expect(access(path.join(root,item))).rejects.toMatchObject({code:'ENOENT'});
  await access(socketPath);
  const retained=createConnection(socketPath); await once(retained,'connect'); retained.destroy();
});

test('审查：真实双账户scope从详情贯穿文件、扫描和下载，审核后仍拒绝native/team', async()=>{
  const f=await fixture(undefined,false,undefined,{skillHub:true});
  const alice=await f.login('alice','audit-alice');
  const bob=await f.login('bob','audit-bob');
  for(const visibility of ['private','public'] as const){
    const slug='audit-'+visibility;
    const {receipt}=await uploadPackage(f,alice.accessToken,slug,visibility);
    const own=await(await f.request(`/api/skills-hub/skills/${slug}?scope=native`,alice.accessToken)).json();
    expect(own.owner.slug).toBe(alice.membership.id);
    for(const scope of ['native','market','team']) for(const suffix of ['', '/files','/file','/scan','/versions','/download']){
      const result=await f.request(`/api/skills-hub/skills/${slug}${suffix}?scope=${scope}&path=SKILL.md`,bob.accessToken);
      expect(result.status).toBe(404); await result.body?.cancel();
    }
    const socket=path.join(f.root,'skillhub/review.sock');
    const inspected=await sendReviewCommand(socket,{action:'inspect',releaseId:receipt.releaseId}) as {revision:number};
    await sendReviewCommand(socket,{action:'review',releaseId:receipt.releaseId,expectedRevision:inspected.revision,decision:'approved',actor:'synthetic-audit',reason:'合成静态包审查'});
    for(const scope of ['native','market','team']) for(const suffix of ['', '/files','/file','/scan','/versions','/download']){
      const result=await f.request(`/api/skills-hub/skills/${slug}${suffix}?scope=${scope}&path=SKILL.md`,bob.accessToken);
      expect(result.status).toBe(visibility==='public'&&scope==='market'?200:404); await result.body?.cancel();
    }
    const source=JSON.parse(await readFile(path.join(f.root,'skillhub/state.json'),'utf8'));
    expect(source.skills.find((row:{slug:string})=>row.slug===slug).membershipId).toBe(alice.membership.id);
  }
});
