// 与当前桌面启动方式一致，同步载入飞书 SDK，保留异步加载接口供上游适配器使用。
import * as sdk from '@larksuiteoapi/node-sdk';

export function getFeishuSdk() { return sdk; }
export async function loadFeishuSdk() { return sdk; }
