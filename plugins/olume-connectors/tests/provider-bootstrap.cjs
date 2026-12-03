// 仅测试：保留原始 URL、请求、取消信号与守卫；DNS/HTTP 只落到合成回环服务。
const dns = require('node:dns/promises');
const { syncBuiltinESMExports } = require('node:module');
const permitted = new Set(['hacker-news.firebaseio.com', 'hn.algolia.com', 'emailvalidation.abstractapi.com']);
dns.lookup = async (hostname) => {
  if (!permitted.has(hostname)) throw new Error('Unexpected DNS target');
  return [{ address: '93.184.216.34', family: 4 }];
};
syncBuiltinESMExports();
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const target = new URL(input instanceof Request ? input.url : String(input));
  if (!permitted.has(target.hostname) || target.protocol !== 'https:') throw new Error('Unexpected provider target');
  const local = new URL(process.argv[3]);
  local.pathname = target.pathname;
  local.search = target.search;
  return originalFetch(local, init);
};
require(process.argv[2]);
