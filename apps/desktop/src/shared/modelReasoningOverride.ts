import type { CatalogModel } from '@cindy/model-providers';

export type ReasoningOverride = NonNullable<CatalogModel['reasoningOverride']>;

export function isReasoningOverride(value: unknown): value is ReasoningOverride {
  return value === 'low-high' || value === 'low-medium-high' || value === 'omit';
}

export function reasoningCapability(model: CatalogModel) {
  if (model.reasoningAutomatic) return model.reasoningAutomatic;
  if (model.thinkingToggle || (model.reasoningOffEffort === 'none' && model.supportsReasoning && !model.efforts.length)) return 'toggle';
  if (model.efforts.length) return 'levels';
  if (model.supportsReasoning === false || model.discoveredMetadata?.efforts?.length === 0 ||
      model.userModelConfig?.discoveredMetadata?.efforts?.length === 0) return 'unsupported';
  return 'unknown';
}

export function canSetReasoning(model: CatalogModel, value: ReasoningOverride | null): boolean {
  const capability = reasoningCapability(model);
  return value === null || capability === 'unknown' ||
    (value === 'omit' && capability !== 'unsupported');
}

export function applyReasoningOverride(model: CatalogModel, value: ReasoningOverride): CatalogModel {
  if (!model.userModelConfig || !canSetReasoning(model, value)) return model;
  const efforts: CatalogModel['efforts'] = value === 'omit' ? [] :
    value === 'low-high' ? ['low', 'high'] : ['low', 'medium', 'high'];
  return {
    ...model,
    reasoningOverride: value,
    reasoningAutomatic: reasoningCapability(model),
    efforts,
    displayEfforts: efforts,
    defaultEffort: value === 'omit' ? null : value === 'low-high' ? 'low' : 'medium',
    effortsUnknown: false,
    supportsReasoning: value !== 'omit',
    thinkingToggle: false,
  };
}
