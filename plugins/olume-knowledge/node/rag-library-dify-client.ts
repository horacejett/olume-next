// MIT © 2023 LangGenius。移植自 Dify 2f409bc9 sdks/nodejs-client/src/client/knowledge-base.ts 第 191–204 行。
// 已安装的 3.1.0 在发送前把正文限为 10000 个字符。上游已去掉这项限制。
// 当前受限传输接管 requestRaw，不重复校验正文，故无需新版 HTTP 的 unboundedBodyStringFields 参数。
import { randomUUID } from 'node:crypto'
import { spaceRoutes, spacePath, spaceStream } from './rag-library-dify-fs-routes.js'
import { row, type Row } from './provider-read.js'
import { KnowledgeBaseClient, type JsonObject, type QueryParams, type DifyResponse, type DocumentTextCreateRequest, type KnowledgeBaseResponse } from 'dify-client'

export class DifyDatasetClient extends KnowledgeBaseClient {
  override async createDocumentByText(datasetId: string, request: DocumentTextCreateRequest): Promise<DifyResponse<KnowledgeBaseResponse>> {
    if (!/^[\w-]+$/u.test(datasetId) || !request.name.trim() || request.name.length > 10000 || !request.text.trim()) {
      throw new Error('invalidRequest')
    }
    return this.http.request({
      method: 'POST',
      path: '/datasets/' + datasetId + '/document/create_by_text',
      data: request,
    })
  }

  async space(action: string, params: Record<string, string>, query: QueryParams = {}, data?: JsonObject | FormData) {
    const route = spaceRoutes.find(item => item.id === action)
    if (!route) throw new Error('invalidRequest')
    const reply = await this.http.request<KnowledgeBaseResponse>({
      path: spacePath(route, params), method: route.method, query, data,
      headers: route.once ? { 'Idempotency-Key': randomUUID() } : undefined,
    })
    if (route.id !== 'fsCreateQuery') return reply
    return this.answer(reply.data)
  }

  private async answer(admitted: Row): Promise<DifyResponse<KnowledgeBaseResponse>> {
    const token = admitted.token
    const trace = admitted.trace_id ?? admitted.traceId
    const request = row(admitted.request)
    if ((admitted.operation_id ?? admitted.operationId) !== 'createQuery' || typeof token !== 'string' || !token
      || typeof trace !== 'string' || !trace || !(request.knowledgeSpaceId ?? request.knowledge_space_id)) throw new Error('writeUncertain')
    const stream = await this.http.requestStream<JsonObject>({
      method: 'POST', path: spaceStream, data: request as JsonObject,
      headers: { 'X-Trace-ID': trace, Authorization: 'Bearer ' + token },
    })
    const events: JsonObject[] = []
    for await (const event of stream) {
      const data = event.data
      if (!data) continue
      const type = String(typeof data === 'string' ? event.event ?? '' : data.event ?? data.type ?? event.event ?? '')
      if (/error|fail/iu.test(type)) throw new Error('writeUncertain')
      if (typeof data !== 'string' || data !== '[DONE]') events.push({ event: type, data })
    }
    if (!events.length || JSON.stringify(events).includes(token)) throw new Error('writeUncertain')
    return { status: stream.status, headers: {}, data: { trace_id: trace, events } }
  }
}
