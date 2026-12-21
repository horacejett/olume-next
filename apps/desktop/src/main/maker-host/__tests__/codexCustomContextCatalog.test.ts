import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import nativeFallbackPrompt from '../codex-native-fallback-prompt.md?raw';

import {
  extractBundledCodexModelCatalog,
  prepareCodexAccountReadCatalog,
  prepareCodexCustomContextCatalog,
  prepareCodexGuestModelCatalog,
  patchCodexModelMaxContextWindow,
  nativeCodexFallbackModel,
} from '../codex-custom-context-catalog.js';

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function createFixtureBinary(
  catalog: unknown,
  lineEnding: '\n' | '\r\n' = '\n',
): Promise<{ root: string; binaryPath: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-codex-catalog-'));
  tempRoots.push(root);
  const binaryPath = path.join(root, process.platform === 'win32' ? 'codex.exe' : 'codex');
  const invalidCandidate = Buffer.from('{\n  "models": [invalid]}', 'utf8');
  const bundled = Buffer.from(JSON.stringify(catalog, null, 2).replace(/\n/g, lineEnding), 'utf8');
  await fs.writeFile(binaryPath, Buffer.concat([
    Buffer.alloc(61, 0x41),
    invalidCandidate,
    Buffer.alloc(47, 0x42),
    bundled,
    Buffer.alloc(37, 0x43),
  ]));
  return { root, binaryPath };
}

describe('Codex custom context model catalog', () => {
  // Unit: a guest's native Codex children used the unfiltered binary catalog.
  // One granted model must keep native metadata while the ungranted sibling
  // disappears from the actual model_catalog_json passed to app-server.
  it('writes only granted models for the guest app-server and preserves custom context metadata', async () => {
    const granted = { slug: 'gpt-5.5', base_instructions: 'native prompt', context_window: 272000 };
    const { root, binaryPath } = await createFixtureBinary({ models: [granted, { slug: 'private-model' }] });
    const prepared = await prepareCodexGuestModelCatalog({ binaryPath, codexHome: root,
      modelIds: ['gpt-5.5'], baseCatalog: { models: [{ ...granted, max_context_window: 1000000 }, { slug: 'private-model' }] } });
    expect(JSON.parse(await fs.readFile(prepared.catalogPath, 'utf8')).models).toEqual([{ ...granted, max_context_window: 1000000 }]);
    expect(prepared.extraArgs).toEqual(['-c', `model_catalog_json=${JSON.stringify(prepared.catalogPath)}`]);
    await expect(prepareCodexGuestModelCatalog({ binaryPath, codexHome: root, modelIds: [] })).rejects.toThrow('no authorized models');
  });
  it('materializes one reusable account-only catalog without altering profile settings or model caches', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'account read catalog-'));
    tempRoots.push(root);
    const [first, second] = await Promise.all([prepareCodexAccountReadCatalog(root), prepareCodexAccountReadCatalog(root)]);
    expect(second).toEqual(first);
    const file = JSON.parse(first[1].slice('model_catalog_json='.length));
    expect(first).toEqual(['-c', 'model_catalog_json=' + JSON.stringify(file)]);
    expect(path.dirname(file)).toBe(path.join(root, 'olume-runtime', 'model-catalogs'));
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ models: [nativeCodexFallbackModel('olume-account-probe', '')] });
    expect(await fs.readdir(root)).toEqual(['olume-runtime']);
    await fs.writeFile(file, 'changed');
    await expect(prepareCodexAccountReadCatalog(root)).rejects.toThrow('corruption');
    expect(await fs.readFile(file, 'utf8')).toBe('changed');
  });

  it('extracts the complete embedded catalog across chunk boundaries', async () => {
    const catalog = {
      models: [
        {
          slug: 'gpt-5.6-sol',
          context_window: 272_000,
          max_context_window: 272_000,
          base_instructions: 'keep braces { and } plus an escaped quote " intact',
        },
      ],
    };
    const { binaryPath } = await createFixtureBinary(catalog);

    await expect(
      extractBundledCodexModelCatalog(binaryPath, { scanChunkBytes: 64 }),
    ).resolves.toEqual(catalog);
  });

  it('extracts the CRLF catalog embedded by the Windows build', async () => {
    const catalog = {
      models: [{ slug: 'gpt-5.6-sol', context_window: 272_000, max_context_window: 272_000 }],
    };
    const { binaryPath } = await createFixtureBinary(catalog, '\r\n');

    await expect(
      extractBundledCodexModelCatalog(binaryPath, { scanChunkBytes: 64 }),
    ).resolves.toEqual(catalog);
  });

  it('keeps context_window at 272K and only raises the selected model maximum', async () => {
    const otherModel = {
      slug: 'gpt-5.4-mini',
      context_window: 128_000,
      max_context_window: 128_000,
    };
    const { root, binaryPath } = await createFixtureBinary({
      models: [
        {
          slug: 'gpt-5.6-sol',
          context_window: 272_000,
          max_context_window: 272_000,
          base_instructions: 'preserve the full descriptor',
        },
        otherModel,
      ],
    });
    const codexHome = path.join(root, 'codex-home');

    const prepared = await prepareCodexCustomContextCatalog({
      binaryPath,
      codexHome,
      modelId: 'gpt-5.6-sol',
      contextWindow: 700_000,
      scanChunkBytes: 64,
    });
    const written = JSON.parse(await fs.readFile(prepared.catalogPath, 'utf8')) as {
      models: Array<Record<string, unknown>>;
    };

    expect(written.models[0]).toMatchObject({
      slug: 'gpt-5.6-sol',
      context_window: 272_000,
      max_context_window: 700_000,
      base_instructions: 'preserve the full descriptor',
    });
    expect(written.models[1]).toEqual(otherModel);
    expect(prepared.extraArgs).toEqual([
      '-c',
      `model_catalog_json=${JSON.stringify(prepared.catalogPath)}`,
    ]);
  });

  it('patches an in-memory smart catalog while preserving routed models and the exact bundled root descriptor', async () => {
    const bundledRoot = {
      slug: 'gpt-5.6-sol',
      context_window: 272_000,
      max_context_window: 272_000,
      base_instructions: 'bundled root instructions',
    };
    const { root, binaryPath } = await createFixtureBinary({
      models: [bundledRoot, { slug: 'gpt-5.6-terra', multi_agent_version: 'v2' }],
    });
    const smartModel = {
      slug: 'deepseek/deepseek-v4-flash',
      multi_agent_version: 'v2',
      base_instructions: 'smart routed instructions',
    };

    const prepared = await prepareCodexCustomContextCatalog({
      binaryPath,
      codexHome: path.join(root, 'codex-home'),
      modelId: 'gpt-5.6-sol',
      contextWindow: 1_050_000,
      scanChunkBytes: 64,
      baseCatalog: {
        models: [
          { slug: 'gpt-5.6-terra', multi_agent_version: 'v2' },
          smartModel,
        ],
      },
    });
    const written = JSON.parse(await fs.readFile(prepared.catalogPath, 'utf8')) as {
      models: Array<Record<string, unknown>>;
    };

    expect(written.models).toContainEqual(smartModel);
    expect(written.models).toContainEqual({
      ...bundledRoot,
      max_context_window: 1_050_000,
    });
  });

  it('fails visibly if an unknown model fallback cannot be verified against this binary', async () => {
    const { root, binaryPath } = await createFixtureBinary({
      models: [{ slug: 'gpt-5.4', context_window: 272_000, max_context_window: 272_000 }],
    });

    await expect(prepareCodexCustomContextCatalog({
      binaryPath,
      codexHome: path.join(root, 'codex-home'),
      modelId: 'gpt-5.6-sol',
      contextWindow: 700_000,
      scanChunkBytes: 64,
    })).rejects.toThrow('native fallback metadata changed');
  });

  it('uses a newly discovered GPT model absent from the installed binary', async () => {
    const { root, binaryPath } = await createFixtureBinary({ models: [{ slug: 'gpt-5.4' }] });
    const native = { slug: 'gpt-6-astra', context_window: 272_000, max_context_window: 872_000,
      model_messages: { instructions_template: 'latest native prompt' }, comp_hash: 'native-compaction-id' };
    await fs.writeFile(path.join(root, 'models_cache.json'), JSON.stringify({ models: [native] }));
    const result = await prepareCodexCustomContextCatalog({ binaryPath, codexHome: root,
      modelId: 'codex/gpt-6-astra', contextWindow: 1_000_000, scanChunkBytes: 64 });
    const catalog = JSON.parse(await fs.readFile(result.catalogPath, 'utf8'));
    expect(catalog.models).toContainEqual({ ...native, slug: 'codex/gpt-6-astra', max_context_window: 1_000_000 });
    expect(catalog.models).toContainEqual(native);
  });

  it.each(['\n', '\r\n'] as const)('declares freeform apply_patch only for normal custom-context fallback descriptors (%j)', async lineEnding => {
    const known = { slug: 'known-model', base_instructions: 'Use the declared native tools.',
      apply_patch_tool_type: 'freeform', context_window: 272_000 };
    const { root, binaryPath } = await createFixtureBinary({ models: [known] }, lineEnding);
    await fs.appendFile(binaryPath, nativeFallbackPrompt.replace(/\r?\n/g, lineEnding));
    const options = { binaryPath, codexHome: root, modelId: 'unknown-model', contextWindow: 272_000 };
    const first = await prepareCodexCustomContextCatalog(options);
    const second = await prepareCodexCustomContextCatalog(options);
    expect(second.catalogPath).toBe(first.catalogPath);
    const custom = JSON.parse(await fs.readFile(first.catalogPath, 'utf8'));
    expect(custom.models[0]).toEqual(known);
    expect(custom.models[1].apply_patch_tool_type).toBe('freeform');
    const restrictedCustom = await prepareCodexCustomContextCatalog({ ...options, allowFallbackApplyPatch: false });
    const restrictedEntry = JSON.parse(await fs.readFile(restrictedCustom.catalogPath, 'utf8')).models[1];
    expect(restrictedEntry).not.toHaveProperty('apply_patch_tool_type');
    const guest = await prepareCodexGuestModelCatalog({ binaryPath, codexHome: root, modelIds: ['unknown-model'] });
    const generated = JSON.parse(await fs.readFile(guest.catalogPath, 'utf8')).models[0];
    expect(custom.models[1].base_instructions).toBe(generated.base_instructions);
    expect(generated).not.toHaveProperty('apply_patch_tool_type');
    expect(generated).toMatchObject({ shell_type: 'unified_exec', experimental_supported_tools: [] });
    expect(generated.base_instructions).toContain('Follow the current tool declarations');
    expect(generated.base_instructions).toContain('only when declared there');
    expect(generated.base_instructions).toContain('shell command `apply_patch`');
    expect(generated.base_instructions).not.toContain('Use the `apply_patch` tool to edit files (NEVER');
  });

  it.each(['\n', '\r\n'] as const)('preserves verified native unknown-model behavior with %j line endings', async (lineEnding) => {
    const { root, binaryPath } = await createFixtureBinary({ models: [{ slug: 'gpt-5.4' }] }, lineEnding);
    const instructions = nativeFallbackPrompt.replace(/\r?\n/g, lineEnding);
    await fs.appendFile(binaryPath, instructions);
    const result = await prepareCodexCustomContextCatalog({ binaryPath, codexHome: root,
      modelId: 'glm-5.3', contextWindow: 500_000, scanChunkBytes: 64 });
    const catalog = JSON.parse(await fs.readFile(result.catalogPath, 'utf8'));
    expect(catalog.models[1]).toEqual({ ...nativeCodexFallbackModel('glm-5.3', instructions),
      apply_patch_tool_type: 'freeform', max_context_window: 500_000 });
  });

  it('keeps user-owned catalog instructions untouched', async () => {
    const { root, binaryPath } = await createFixtureBinary({ models: [{ slug: 'gpt-5.4' }] });
    const native = { slug: 'glm', base_instructions: '## Planning\nYou have access to an `update_plan` tool\nUser-owned text.\n' };
    await fs.writeFile(path.join(root, 'custom.json'), JSON.stringify({ models: [native] }));
    await fs.writeFile(path.join(root, 'config.toml'), 'model_catalog_json = "custom.json"');
    const result = await prepareCodexCustomContextCatalog({ binaryPath, codexHome: root,
      modelId: 'glm', contextWindow: 500_000, scanChunkBytes: 64 });
    const catalog = JSON.parse(await fs.readFile(result.catalogPath, 'utf8'));
    expect(catalog.models[0]).toEqual({ ...native, max_context_window: 500_000 });
  });

  it('keeps wire aliases independent and preserves native instructions and tools', () => {
    const native = { slug: 'gpt-6-astra', context_window: 272_000, max_context_window: 872_000,
      model_messages: { instructions_template: 'native prompt' }, shell_type: 'unified_exec', comp_hash: 'opaque' };
    const result = patchCodexModelMaxContextWindow({ models: [native] }, 'codex/gpt-6-astra', 1_000_000);
    expect(result.models[0]).toEqual(native);
    expect(result.models[1]).toEqual({ ...native, slug: 'codex/gpt-6-astra', max_context_window: 1_000_000 });
  });

  it('uses native unknown-model defaults for GLM instead of cloning GPT behavior', () => {
    const result = patchCodexModelMaxContextWindow({ models: [{ slug: 'gpt-5.4', multi_agent_version: 'v2' }] }, 'glm-5.3', 500_000);
    expect(result.models[1]).toEqual({ ...nativeCodexFallbackModel('glm-5.3'), max_context_window: 500_000 });
    expect(result.models[1].multi_agent_version).toBeUndefined();
  });

  it('reuses one immutable catalog across concurrent session starts', async () => {
    const { root, binaryPath } = await createFixtureBinary({
      models: [{ slug: 'gpt-5.6-sol', context_window: 272_000, max_context_window: 272_000 }],
    });
    const codexHome = path.join(root, 'codex-home');

    const prepared = await Promise.all(Array.from({ length: 8 }, () =>
      prepareCodexCustomContextCatalog({
        binaryPath,
        codexHome,
        modelId: 'gpt-5.6-sol',
        contextWindow: 700_000,
        scanChunkBytes: 64,
      })));

    expect(new Set(prepared.map((entry) => entry.catalogPath))).toHaveLength(1);
    await expect(fs.readFile(prepared[0].catalogPath, 'utf8')).resolves.toContain(
      '"max_context_window":700000',
    );
  });
});
