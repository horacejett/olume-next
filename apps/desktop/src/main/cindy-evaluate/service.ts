import { refreshXdGatewayModels } from '../model-access/index.js';
import { getAuthState } from '../authManager.js';
import { resolveGatewayConnection } from '../model-access/gatewayConnection.js';
import { outboundFetch } from '../maker-host/outbound-fetch.js';
import { getMaker } from '../maker-host/index.js';
import { requestUtilityText } from '../utility-model/oneShotCandidates.js';
import { getGatewayModelPricing, getModelPriceQuote } from '../usage/modelPricing.js';
import { prepareGatewayMediaBilling } from '../usage/gatewayMediaBilling.js';
import { withAuxiliaryUsage } from './nativeUsage.js';
import { listRemoteDecisionModels, callRemoteDecisions } from './remoteDecisions.js';
import { createEvaluationService, type EvaluationServicePorts } from './evaluationServiceCore.js';
import { listEvaluationModels } from './models.js';
import { listOwnDecisionModels, resolveOwnDecisionModel } from './ownModels.js';
import { nativeDecisionUsageTokens, runOpenAiNativeDecisions } from './openaiNativeDecisions.js';
import { runSystemOneNativeDecisions } from './systemOneDecisions.js';

export { EvaluationError } from './errors.js';
export { evaluationFailure } from './ownModelFailure.js';
export { listEvaluationModels } from './models.js';
export { readEvaluationImageFile } from './evaluationServiceCore.js';
export type { EvaluationContext } from './decisionInput.js';

export function createDesktopEvaluation(remote?: EvaluationServicePorts['remote']) {
  return createEvaluationService({
    ownerGeneration: () => getAuthState().ownerGeneration,
    listModels: api => listEvaluationModels(api),
    ownModels: { list: () => listOwnDecisionModels(), resolve: (modelId, providerId) => resolveOwnDecisionModel(modelId, providerId) },
    remote,
    native: {
      run: ({ model, questions, state, context }) => withAuxiliaryUsage(model.agentKind, {
        source: 'decisions', sessionId: context.sessionId, providerId: model.provider_id, model: model.id,
        transport: 'openai-decisions',
      }, record => runOpenAiNativeDecisions({
        model, questions, state, context,
        onUsage: usage => record(nativeDecisionUsageTokens(usage)),
      })),
    },
    systemOne: {
      run: ({ model, questions, state, context }) => withAuxiliaryUsage(model.agentKind, {
        source: 'decisions', sessionId: context.sessionId, providerId: model.provider_id, model: model.id,
        transport: 'typesafe-system-one',
      }, record => runSystemOneNativeDecisions({
        model, questions, state, context,
        onUsage: usage => record(nativeDecisionUsageTokens(usage)),
      })),
    },
    requestUtilityText: (prompt, options) => requestUtilityText(getMaker(), prompt, options),
    gatewayConnection: () => resolveGatewayConnection('xd'),
    refreshGatewayModels: async () => { await refreshXdGatewayModels(); },
    priceQuote: async model => getModelPriceQuote(await getGatewayModelPricing(), 'xd', model),
    prepareBilling: input => prepareGatewayMediaBilling(input),
    fetch: (url, init, beforeDispatch) => outboundFetch(url, init, beforeDispatch),
  });
}

export const callEvaluate = createDesktopEvaluation({
  list: listRemoteDecisionModels,
  call: callRemoteDecisions,
}).callEvaluate;
