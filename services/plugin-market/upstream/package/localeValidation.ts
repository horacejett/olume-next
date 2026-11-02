// 摘自固定 v121 shared/ghost.ts；仅依赖改用同版本公开协议类型。
import { GHOST_MANIFEST_SUMMARY_MAX_CHARS, type GhostMainViewDecl, type GhostManifest, type GhostNetworkNeeds, type GhostNodeNeeds, type GhostPanelDecl, type GhostSetupDecl, type GhostSetupGroup, type GhostSetupRequirement, type GhostTaskViewDecl, type GhostToolDecl } from '../protocol/src/manifest.js';


/**
 * 单个插件 locale 文件的 manifest 文案。协议键、工具名和参数名不翻译；
 * tools 以稳定 tool name 对齐，避免数组顺序变化导致翻译错位。
 * 所有条目都是可选项：缺失的条目在解析时回退原 manifest 文案。
 */
export interface GhostManifestLocaleResource {
  name?: string;
  description?: string;
  whenToUse?: string;
  tools?: Record<
    string,
    {
      description: string;
      /** JSON Pointer → 该参数 schema 节点已有的 title / description 翻译。 */
      parameters?: Record<string, { title?: string; description?: string }>;
    }
  >;
  panel?: { title: string };
  mainView?: { title: string };
  taskView?: { title: string };
  network?: {
    secrets?: Record<string, { label: string; hint?: string }>;
    connections?: Record<string, { label: string; hint?: string }>;
  };
  node?: {
    secretBindings?: Record<string, { label: string; hint?: string }>;
  };
  setup?: {
    kv?: Record<string, { label: string }>;
  };
}


function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}


type GhostSchemaLocaleText = { title?: string; description?: string };

type GhostSchemaLocaleShape = { title: boolean; description: boolean };


const GHOST_SCHEMA_MAP_KEYWORDS = [
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
] as const;

const GHOST_SCHEMA_SINGLE_KEYWORDS = [
  'additionalProperties',
  'unevaluatedProperties',
  'propertyNames',
  'items',
  'contains',
  'not',
  'if',
  'then',
  'else',
] as const;

const GHOST_SCHEMA_ARRAY_KEYWORDS = ['allOf', 'anyOf', 'oneOf', 'prefixItems'] as const;


function ghostJsonPointerChild(pointer: string, segment: string | number): string {
  const escaped = String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
  return `${pointer}/${escaped}`;
}


/** 收集 JSON Schema 节点中已有的 title / description，以 JSON Pointer 稳定寻址。 */
function collectGhostSchemaLocaleShape(
  schema: unknown,
  pointer = '',
  result: Record<string, GhostSchemaLocaleShape> = Object.create(null) as Record<
    string,
    GhostSchemaLocaleShape
  >,
): Record<string, GhostSchemaLocaleShape> {
  if (!isPlainObject(schema)) return result;
  const title = typeof schema.title === 'string';
  const description = typeof schema.description === 'string';
  if (title || description) result[pointer] = { title, description };
  for (const keyword of GHOST_SCHEMA_MAP_KEYWORDS) {
    const children = schema[keyword];
    if (!isPlainObject(children)) continue;
    for (const [key, child] of Object.entries(children)) {
      collectGhostSchemaLocaleShape(
        child,
        ghostJsonPointerChild(ghostJsonPointerChild(pointer, keyword), key),
        result,
      );
    }
  }
  for (const keyword of GHOST_SCHEMA_SINGLE_KEYWORDS) {
    collectGhostSchemaLocaleShape(schema[keyword], ghostJsonPointerChild(pointer, keyword), result);
  }
  for (const keyword of GHOST_SCHEMA_ARRAY_KEYWORDS) {
    const children = schema[keyword];
    if (!Array.isArray(children)) continue;
    children.forEach((child, index) => {
      collectGhostSchemaLocaleShape(
        child,
        ghostJsonPointerChild(ghostJsonPointerChild(pointer, keyword), index),
        result,
      );
    });
  }
  return result;
}


/**
 * 校验 locale 文件。翻译是可选项(2026-07-25 起):文件里**提供**的条目严格
 * 校验——未知工具、未知 key、未知字段、原 manifest 没有的条目、类型或长度
 * 不合格照旧拒绝(防止翻译错位与哑弹);**未提供**的条目不再拒绝,解析时
 * 回退原 manifest 文案。完整翻译仍是质量推荐项,但不是装入/打包门槛。
 */
export function validateGhostManifestLocaleResource(
  raw: unknown,
  manifest: GhostManifest,
): { ok: true; resource: GhostManifestLocaleResource } | { ok: false; reason: string } {
  if (!isPlainObject(raw)) return { ok: false, reason: 'locale 文件必须是对象' };
  const allowedTopLevelFields = new Set([
    'name',
    'description',
    'whenToUse',
    'tools',
    'panel',
    'mainView',
    'taskView',
    'network',
    'node',
    'setup',
  ]);
  const unknownTopLevelField = Object.keys(raw).find((field) => !allowedTopLevelFields.has(field));
  if (unknownTopLevelField) {
    return { ok: false, reason: `locale 含未知字段 ${JSON.stringify(unknownTopLevelField)}` };
  }
  if (
    raw.name !== undefined &&
    (typeof raw.name !== 'string' || raw.name.trim().length === 0 || raw.name.length > 64)
  ) {
    return { ok: false, reason: 'locale.name 必须是 1–64 字符的非空字符串' };
  }
  const optionalText = (
    field: 'description' | 'whenToUse',
    max: number,
  ): string | undefined | { error: string } => {
    const value = raw[field];
    if (value === undefined) return undefined;
    if (manifest[field] === undefined) {
      return { error: `locale.${field} 不应存在：原 manifest 未声明该字段` };
    }
    if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
      return { error: `locale.${field} 必须是 1–${max} 字符的非空字符串` };
    }
    return value;
  };
  const description = optionalText('description', GHOST_MANIFEST_SUMMARY_MAX_CHARS);
  if (isPlainObject(description) && typeof description.error === 'string') {
    return { ok: false, reason: description.error };
  }
  const whenToUse = optionalText('whenToUse', GHOST_MANIFEST_SUMMARY_MAX_CHARS);
  if (isPlainObject(whenToUse) && typeof whenToUse.error === 'string') {
    return { ok: false, reason: whenToUse.error };
  }

  let tools: GhostManifestLocaleResource['tools'];
  if (raw.tools !== undefined) {
    if (manifest.tools === undefined) {
      return { ok: false, reason: 'locale.tools 不应存在：原 manifest 未声明工具' };
    }
    if (!isPlainObject(raw.tools)) {
      return { ok: false, reason: 'locale.tools 必须按 tool name 提供对象' };
    }
    const expectedNames = new Set(manifest.tools.map((tool) => tool.name));
    const actualNames = Object.keys(raw.tools);
    const unknown = actualNames.find((name) => !expectedNames.has(name));
    if (unknown) return { ok: false, reason: `locale.tools 含未知工具 ${JSON.stringify(unknown)}` };
    tools = Object.create(null) as NonNullable<GhostManifestLocaleResource['tools']>;
    for (const tool of manifest.tools) {
      const localized = raw.tools[tool.name];
      if (localized === undefined) continue; // 缺译:该工具整体回退原文
      if (!isPlainObject(localized)) {
        return { ok: false, reason: `locale.tools[${JSON.stringify(tool.name)}] 必须是对象` };
      }
      const unknownToolField = Object.keys(localized).find(
        (field) => field !== 'description' && field !== 'parameters',
      );
      if (unknownToolField) {
        return {
          ok: false,
          reason: `locale.tools[${JSON.stringify(tool.name)}] 含未知字段 ${JSON.stringify(unknownToolField)}`,
        };
      }
      if (
        typeof localized.description !== 'string' ||
        localized.description.trim().length === 0 ||
        localized.description.length > 1024
      ) {
        return {
          ok: false,
          reason: `locale.tools[${JSON.stringify(tool.name)}].description 必须是 1–1024 字符的非空字符串`,
        };
      }
      const parameterShape = collectGhostSchemaLocaleShape(tool.parameters);
      const parameterPointers = Object.keys(parameterShape);
      let parameters: Record<string, GhostSchemaLocaleText> | undefined;
      if (localized.parameters !== undefined) {
        if (parameterPointers.length === 0) {
          return {
            ok: false,
            reason: `locale.tools[${JSON.stringify(tool.name)}].parameters 不应存在：原参数 schema 没有 title / description`,
          };
        }
        if (!isPlainObject(localized.parameters)) {
          return {
            ok: false,
            reason: `locale.tools[${JSON.stringify(tool.name)}].parameters 必须按 JSON Pointer 提供参数文案`,
          };
        }
        const expectedPointers = new Set(parameterPointers);
        const unknownPointer = Object.keys(localized.parameters).find(
          (pointer) => !expectedPointers.has(pointer),
        );
        if (unknownPointer) {
          return {
            ok: false,
            reason: `locale.tools[${JSON.stringify(tool.name)}].parameters 含未知路径 ${JSON.stringify(unknownPointer)}`,
          };
        }
        parameters = Object.create(null) as Record<string, GhostSchemaLocaleText>;
        for (const pointer of parameterPointers) {
          const shape = parameterShape[pointer];
          const localizedText = localized.parameters[pointer];
          if (localizedText === undefined) continue; // 缺译 pointer:回退原文
          if (!isPlainObject(localizedText)) {
            return {
              ok: false,
              reason: `locale.tools[${JSON.stringify(tool.name)}].parameters[${JSON.stringify(pointer)}] 必须是对象`,
            };
          }
          const allowedFields = new Set([
            ...(shape.title ? ['title'] : []),
            ...(shape.description ? ['description'] : []),
          ]);
          const unknownField = Object.keys(localizedText).find(
            (field) => !allowedFields.has(field),
          );
          if (unknownField) {
            return {
              ok: false,
              reason: `locale.tools[${JSON.stringify(tool.name)}].parameters[${JSON.stringify(pointer)}] 含未知字段 ${JSON.stringify(unknownField)}`,
            };
          }
          if (
            localizedText.title !== undefined &&
            (typeof localizedText.title !== 'string' ||
              localizedText.title.trim().length === 0 ||
              localizedText.title.length > 256)
          ) {
            return {
              ok: false,
              reason: `locale.tools[${JSON.stringify(tool.name)}].parameters[${JSON.stringify(pointer)}].title 必须是 1–256 字符的非空字符串`,
            };
          }
          if (
            localizedText.description !== undefined &&
            (typeof localizedText.description !== 'string' ||
              localizedText.description.trim().length === 0 ||
              localizedText.description.length > 1024)
          ) {
            return {
              ok: false,
              reason: `locale.tools[${JSON.stringify(tool.name)}].parameters[${JSON.stringify(pointer)}].description 必须是 1–1024 字符的非空字符串`,
            };
          }
          parameters[pointer] = {
            ...(typeof localizedText.title === 'string' ? { title: localizedText.title } : {}),
            ...(typeof localizedText.description === 'string'
              ? { description: localizedText.description }
              : {}),
          };
        }
      }
      tools[tool.name] = {
        description: localized.description,
        ...(parameters !== undefined ? { parameters } : {}),
      };
    }
  }

  let panel: GhostManifestLocaleResource['panel'];
  if (raw.panel !== undefined) {
    if (manifest.panel?.title === undefined) {
      return { ok: false, reason: 'locale.panel 不应存在：原 manifest 未声明 panel.title' };
    }
    if (!isPlainObject(raw.panel)) {
      return { ok: false, reason: 'locale.panel 必须是含 title 的对象' };
    }
    const unknownPanelField = Object.keys(raw.panel).find((field) => field !== 'title');
    if (unknownPanelField) {
      return { ok: false, reason: `locale.panel 含未知字段 ${JSON.stringify(unknownPanelField)}` };
    }
    if (
      typeof raw.panel.title !== 'string' ||
      raw.panel.title.trim().length === 0 ||
      raw.panel.title.length > 64
    ) {
      return { ok: false, reason: 'locale.panel.title 必须是 1–64 字符的非空字符串' };
    }
    panel = { title: raw.panel.title };
  }

  let mainView: GhostManifestLocaleResource['mainView'];
  if (raw.mainView !== undefined) {
    if (manifest.mainView?.title === undefined) {
      return {
        ok: false,
        reason: 'locale.mainView 不应存在：原 manifest 未声明 mainView.title',
      };
    }
    if (!isPlainObject(raw.mainView)) {
      return { ok: false, reason: 'locale.mainView 必须是含 title 的对象' };
    }
    const unknownMainViewField = Object.keys(raw.mainView).find((field) => field !== 'title');
    if (unknownMainViewField) {
      return {
        ok: false,
        reason: `locale.mainView 含未知字段 ${JSON.stringify(unknownMainViewField)}`,
      };
    }
    if (
      typeof raw.mainView.title !== 'string' ||
      raw.mainView.title.trim().length === 0 ||
      raw.mainView.title.length > 64
    ) {
      return {
        ok: false,
        reason: 'locale.mainView.title 必须是 1–64 字符的非空字符串',
      };
    }
    mainView = { title: raw.mainView.title };
  }

  let taskView: GhostManifestLocaleResource['taskView'];
  if (raw.taskView !== undefined) {
    if (manifest.taskView?.title === undefined) {
      return {
        ok: false,
        reason: 'locale.taskView 不应存在：原 manifest 未声明 taskView.title',
      };
    }
    if (!isPlainObject(raw.taskView)) {
      return { ok: false, reason: 'locale.taskView 必须是含 title 的对象' };
    }
    const unknownTaskViewField = Object.keys(raw.taskView).find((field) => field !== 'title');
    if (unknownTaskViewField) {
      return {
        ok: false,
        reason: `locale.taskView 含未知字段 ${JSON.stringify(unknownTaskViewField)}`,
      };
    }
    if (
      typeof raw.taskView.title !== 'string' ||
      raw.taskView.title.trim().length === 0 ||
      raw.taskView.title.length > 64
    ) {
      return {
        ok: false,
        reason: 'locale.taskView.title 必须是 1–64 字符的非空字符串',
      };
    }
    taskView = { title: raw.taskView.title };
  }

  const validateLocalizedLabels = (
    rawValue: unknown,
    fieldPath: string,
    declarations: ReadonlyArray<{ key: string; hint?: string }>,
  ):
    | { ok: true; labels?: Record<string, { label: string; hint?: string }> }
    | { ok: false; reason: string } => {
    if (rawValue === undefined) return { ok: true };
    if (declarations.length === 0) {
      return { ok: false, reason: `${fieldPath} 不应存在：原 manifest 未声明对应项目` };
    }
    if (!isPlainObject(rawValue)) {
      return { ok: false, reason: `${fieldPath} 必须按稳定 key 提供对象` };
    }
    const expectedKeys = new Set(declarations.map((declaration) => declaration.key));
    const unknownKey = Object.keys(rawValue).find((key) => !expectedKeys.has(key));
    if (unknownKey) {
      return { ok: false, reason: `${fieldPath} 含未知 key ${JSON.stringify(unknownKey)}` };
    }
    const labels = Object.create(null) as Record<string, { label: string; hint?: string }>;
    for (const declaration of declarations) {
      const localized = rawValue[declaration.key];
      if (localized === undefined) continue; // 缺译:该项回退原文
      if (!isPlainObject(localized)) {
        return { ok: false, reason: `${fieldPath}[${JSON.stringify(declaration.key)}] 必须是对象` };
      }
      const allowedFields =
        declaration.hint !== undefined ? new Set(['label', 'hint']) : new Set(['label']);
      const unknownField = Object.keys(localized).find((field) => !allowedFields.has(field));
      if (unknownField) {
        return {
          ok: false,
          reason: `${fieldPath}[${JSON.stringify(declaration.key)}] 含未知字段 ${JSON.stringify(unknownField)}`,
        };
      }
      if (
        typeof localized.label !== 'string' ||
        localized.label.trim().length === 0 ||
        localized.label.length > 64
      ) {
        return {
          ok: false,
          reason: `${fieldPath}[${JSON.stringify(declaration.key)}].label 必须是 1–64 字符的非空字符串`,
        };
      }
      if (
        localized.hint !== undefined &&
        (typeof localized.hint !== 'string' ||
          localized.hint.trim().length === 0 ||
          localized.hint.length > 200)
      ) {
        return {
          ok: false,
          reason: `${fieldPath}[${JSON.stringify(declaration.key)}].hint 必须是 1–200 字符的非空字符串`,
        };
      }
      labels[declaration.key] = {
        label: localized.label,
        ...(typeof localized.hint === 'string' ? { hint: localized.hint } : {}),
      };
    }
    return { ok: true, labels };
  };

  const secretDecls = manifest.network?.secrets ?? [];
  const connectionDecls = manifest.network?.connections ?? [];
  let network: GhostManifestLocaleResource['network'];
  if (raw.network !== undefined) {
    if (secretDecls.length === 0 && connectionDecls.length === 0) {
      return { ok: false, reason: 'locale.network 不应存在：原 manifest 未声明凭证或连接' };
    }
    if (!isPlainObject(raw.network)) {
      return { ok: false, reason: 'locale.network 必须是含 secrets / connections 的对象' };
    }
    const unknownNetworkField = Object.keys(raw.network).find(
      (field) => field !== 'secrets' && field !== 'connections',
    );
    if (unknownNetworkField) {
      return {
        ok: false,
        reason: `locale.network 含未知字段 ${JSON.stringify(unknownNetworkField)}`,
      };
    }
    const secrets = validateLocalizedLabels(
      raw.network.secrets,
      'locale.network.secrets',
      secretDecls,
    );
    if (!secrets.ok) return secrets;
    const connections = validateLocalizedLabels(
      raw.network.connections,
      'locale.network.connections',
      connectionDecls,
    );
    if (!connections.ok) return connections;
    network = {
      ...(secrets.labels !== undefined ? { secrets: secrets.labels } : {}),
      ...(connections.labels !== undefined ? { connections: connections.labels } : {}),
    };
  }

  const nodeSecretDecls = manifest.node?.secretBindings ?? [];
  let node: GhostManifestLocaleResource['node'];
  if (raw.node !== undefined) {
    if (nodeSecretDecls.length === 0) {
      return { ok: false, reason: 'locale.node 不应存在：原 manifest 未声明 node.secretBindings' };
    }
    if (!isPlainObject(raw.node)) {
      return { ok: false, reason: 'locale.node 必须是含 secretBindings 的对象' };
    }
    const unknownNodeField = Object.keys(raw.node).find((field) => field !== 'secretBindings');
    if (unknownNodeField) {
      return { ok: false, reason: `locale.node 含未知字段 ${JSON.stringify(unknownNodeField)}` };
    }
    const secretBindings = validateLocalizedLabels(
      raw.node.secretBindings,
      'locale.node.secretBindings',
      nodeSecretDecls,
    );
    if (!secretBindings.ok) return secretBindings;
    node = secretBindings.labels !== undefined ? { secretBindings: secretBindings.labels } : {};
  }

  const setupKvDecls = new Map<string, { key: string }>();
  for (const group of manifest.setup?.requires ?? []) {
    for (const requirement of group.anyOf) {
      if (requirement.kind === 'kv') setupKvDecls.set(requirement.key, { key: requirement.key });
    }
  }
  let setup: GhostManifestLocaleResource['setup'];
  if (raw.setup !== undefined) {
    if (setupKvDecls.size === 0) {
      return { ok: false, reason: 'locale.setup 不应存在：原 manifest 未声明 setup kv 项' };
    }
    if (!isPlainObject(raw.setup)) {
      return { ok: false, reason: 'locale.setup 必须是含 kv 的对象' };
    }
    const unknownSetupField = Object.keys(raw.setup).find((field) => field !== 'kv');
    if (unknownSetupField) {
      return { ok: false, reason: `locale.setup 含未知字段 ${JSON.stringify(unknownSetupField)}` };
    }
    const kv = validateLocalizedLabels(raw.setup.kv, 'locale.setup.kv', [...setupKvDecls.values()]);
    if (!kv.ok) return kv;
    if (kv.labels !== undefined) {
      const localizedKv = Object.create(null) as Record<string, { label: string }>;
      for (const [key, localized] of Object.entries(kv.labels)) {
        localizedKv[key] = { label: localized.label };
      }
      setup = { kv: localizedKv };
    } else {
      setup = {};
    }
  }

  return {
    ok: true,
    resource: {
      ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
      ...(typeof description === 'string' ? { description } : {}),
      ...(typeof whenToUse === 'string' ? { whenToUse } : {}),
      ...(tools !== undefined ? { tools } : {}),
      ...(raw.mail === true ? { mail: true as const } : {}),
      ...(panel !== undefined ? { panel } : {}),
      ...(mainView !== undefined ? { mainView } : {}),
      ...(taskView !== undefined ? { taskView } : {}),
      ...(network !== undefined ? { network } : {}),
      ...(node !== undefined ? { node } : {}),
      ...(setup !== undefined ? { setup } : {}),
    },
  };
}
