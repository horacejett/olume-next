// WeKnora v0.9.1 routes_agent.go + handler/organization.go。
// 组织和分享只从同源服务再查，预演指纹包含目标、原权限和成员数，不向工作台传递邀请码。
import { row, rows } from './provider-read.js';
import { action, done, envelope, plan, readonlyPlan, select, selected, text, type Scope } from './tencent-management-shared.js';
import { checkReceipt, validId } from './tencent-weknora.js';
import type { LibraryField, LibraryInput, LibraryPlan } from './types.js';

const permissions = [{ id: 'viewer', title: '只读' }, { id: 'editor', title: '可编辑' }];
const permission = (role: unknown) => role === 'admin' ? '管理员' : selected(permissions, String(role)).title;
const endpoint = (scope: Scope) => scope.base + '/shares';
function id(v: unknown) {
  if (typeof v !== 'string') throw new Error('invalidResponse');
  return validId(v);
}
function label(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('invalidResponse');
  return value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim();
}
function unique<T extends { id: string }>(entries: T[]) {
  if (new Set(entries.map(item => item.id)).size !== entries.length) throw new Error('directoryChanged');
  return entries;
}
async function organizations(scope: Scope) {
  const data = await scope.api.request('organizations');
  return unique(rows(data.organizations).map(org => ({
    id: id(org.id), title: label(org.name) + ' · ' + id(org.id), count: org.member_count, role: org.my_role,
  })));
}
async function shares(scope: Scope) {
  const data = await scope.api.request(endpoint(scope));
  return unique(rows(data.shares).map(share => {
    if (share.knowledge_base_id !== scope.kb) throw new Error('writeDenied');
    const org = id(share.organization_id);
    return { id: id(share.id), org, role: share.permission, created: share.created_at,
      title: [share.organization_name && label(share.organization_name), org, permission(share.permission)].filter(Boolean).join(' · ') };
  }));
}
const group = '组织分享';
const read = (key: string, title: string, effect: string, fields: LibraryField[] = []) => action(group, key, title, effect, fields, true);
const choices = (items: { id: string; title: string }[]) => items.map(({ id, title }) => ({ id, title }));
const disclosure = '需要完全访问权限。分享面向整个组织，包括加入该组织的其他工作区。';

export async function shareActions(scope: Scope, selection?: LibraryInput) {
  const name = selection?.action;
  const orgs = name && ['kbShareCreate', 'kbOrgShares', 'kbOrgBases'].includes(name) ? await organizations(scope) : [];
  const grants = name && ['kbShareUpdate', 'kbShareDelete'].includes(name) ? await shares(scope) : [];
  const org = select('organization', '组织名称与编号', choices(orgs), undefined, true);
  const share = select('share', '已分享的组织与权限', choices(grants), undefined, true);
  const access = select('permission', '授予组织的权限', permissions);
  return [
    read('kbShared', '共享给我的知识库', '仅显示本连接可访问的知识库。'),
    read('kbOrgBases', '查看组织知识库', '列出组织内本连接可访问的知识库。', [org]),
    read('kbOrgShares', '查看组织分享记录', '查看组织内本连接可访问的知识库及权限。', [org]),
    read('kbShares', '查看本库分享', '列出本库已分享的组织和权限。需要完全访问权限。'),
    action(group, 'kbShareCreate', '分享整个知识库', disclosure, [org, access]),
    action(group, 'kbShareUpdate', '修改分享权限', disclosure, [share, access]),
    action(group, 'kbShareDelete', '取消组织分享', '该组织的成员将失去通过此分享获得的访问权限，已保存的副本不会收回。', [share]),
  ];
}

function sharedReport(scope: Scope, data: unknown, org?: string) {
  const visible = new Map(scope.bases.map(b => [b.id, b.title]));
  const details = rows(data).flatMap(item => {
    if (org && item.organization_id && item.organization_id !== org) throw new Error('writeDenied');
    const kb = item.knowledge_base_id ?? row(item.knowledge_base).id;
    if (typeof kb !== 'string' || !visible.has(kb)) return [];
    const role = item.my_permission ?? item.permission;
    return [[visible.get(kb), item.organization_name, item.is_mine ? '本工作区' : role && permission(role), kb].filter(Boolean).join(' · ')];
  });
  return readonlyPlan('当前连接可见的 ' + details.length + ' 项分享', details);
}

export async function sharePlan(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const { api, kb } = scope;
  const key = input.action;
  if (key === 'kbShared') return sharedReport(scope, (await envelope(api, 'shared-knowledge-bases')).data);
  if (key === 'kbOrgBases' || key === 'kbOrgShares') {
    const org = selected(await organizations(scope), text(input, 'organization'));
    const path = 'organizations/' + org.id;
    const result = key === 'kbOrgBases' ? (await envelope(api, path + '/shared-knowledge-bases')).data :
      (await api.request(path + '/shares')).shares;
    return sharedReport(scope, result, org.id);
  }
  const all = await shares(scope);
  if (key === 'kbShares') return readonlyPlan('本库已分享给 ' + all.length + ' 个组织', all.map(e => e.title));
  if (!['kbShareCreate', 'kbShareUpdate', 'kbShareDelete'].includes(key)) throw new Error('unsupportedAction');
  if (scope.info.my_permission === 'viewer') throw new Error('writeDenied');
  const create = key === 'kbShareCreate';
  const remove = key === 'kbShareDelete';
  const grant = create ? undefined : selected(all, text(input, 'share'));
  const target = grant?.org ?? text(input, 'organization');
  const org = selected(await organizations(scope), target);
  if (create && all.some(item => item.org === org.id)) throw new Error('documentExists');
  const access = remove ? undefined : selected(permissions, text(input, 'permission'));
  if (grant && access?.id === grant.role) throw new Error('invalidRequest');
  const title = remove ? '取消分享' : '授予' + access!.title;
  const summary = title + ' · ' + org.id + ' · ' + org.title.split(' · ')[0] + ' · ' + scope.name;
  const details = ['整个知识库「' + scope.name + '」 · ' + kb, '目标组织 ' + org.title,
    '当前成员数 ' + (org.count ?? '未提供'), '原权限 ' + (grant ? permission(grant.role) : '未分享'), '操作后 ' + (access?.title ?? '取消分享')];
  return plan(input, [kb, scope.info.my_permission, scope.info.updated_at, org, all], summary, details, async () => {
    if (!grant) {
      const result = await api.request(endpoint(scope), 'POST', { organization_id: org.id, permission: access!.id });
      checkReceipt(result.id && result.knowledge_base_id === kb && result.organization_id === org.id && result.permission === access!.id);
    } else {
      await envelope(api, endpoint(scope) + '/' + grant.id, remove ? 'DELETE' : 'PUT', remove ? undefined : { permission: access!.id });
    }
    const current = (await shares(scope)).find(s => s.org === org.id);
    checkReceipt(remove ? !current : current && current.role === access!.id && (!grant || grant.id === current.id));
    return done(title + '成功。', details);
  });
}
