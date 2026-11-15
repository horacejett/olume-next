import { describe, expect, it } from 'vitest';
import {
  classifyLegacyModel,
  legacyOpenAiImagesBaseUrl,
  planLegacyOpenAiImageModel,
} from '../model-plan.js';

describe('旧版模型映射', () => {
  it('区分会话兼容、图片输入和纯图片生成；混合能力保留会话入口', () => {
    expect(
      classifyLegacyModel({ id: 'private-chat', capabilities: ['image-input'] }).conversation,
    ).toBe(true);
    expect(classifyLegacyModel({ id: 'gpt-image-2' })).toEqual({
      conversation: false,
      imageProtocol: 'openai-images',
      imageProtocolExplicit: false,
    });
    expect(
      classifyLegacyModel({
        id: 'gemini-3.1-flash-image',
        capabilities: ['image-generation', ' TEXT_GENERATION '],
        imageGenerationProtocol: 'google-generate-content',
      }),
    ).toEqual({
      conversation: true,
      imageProtocol: 'google-generate-content',
      imageProtocolExplicit: true,
    });
  });

  it('仅显式 OpenAI Images 纯生图模型生成默认停用的模型，不按名称或未知协议推测接线', () => {
    const images = { id: 'private-image', name: '示例' };
    expect(
      planLegacyOpenAiImageModel(
        images,
        classifyLegacyModel({
          ...images,
          imageGenerationProtocol: 'openai-images',
        }),
      ),
    ).toEqual({
      ...images,
      mode: 'image_generation',
      defaultEnabled: false,
    });
    expect(
      planLegacyOpenAiImageModel(
        images,
        classifyLegacyModel({
          ...images,
          capabilities: ['image_generation'],
        }),
      ),
    ).toBeUndefined();
    for (const protocol of ['google-generate-content', 'future-images-v2']) {
      expect(
        planLegacyOpenAiImageModel(
          images,
          classifyLegacyModel({
            ...images,
            imageGenerationProtocol: protocol,
          }),
        ),
      ).toBeUndefined();
    }
  });

  it('保留已配置的网关前缀和 Images 路径，不碰需要手工确认的地址', () => {
    expect(legacyOpenAiImagesBaseUrl('https://gateway.example/olume/v1/')).toBe(
      'https://gateway.example/olume/v1',
    );
    expect(legacyOpenAiImagesBaseUrl('http://127.0.0.1:9000/proxy/v1/images/edits')).toBe(
      'http://127.0.0.1:9000/proxy/v1',
    );
    for (const bad of [
      'https://gateway.example/proxy',
      'https://gateway.example/proxy/images/generations',
      'https://gateway.example/v1/chat/completions',
      'https://user:password@gateway.example/v1',
      'https://gateway.example/v1?token=hidden',
      'https://gateway.example/v1#hidden',
      'file:///tmp/v1',
    ])
      expect(legacyOpenAiImagesBaseUrl(bad)).toBeUndefined();
  });
});
