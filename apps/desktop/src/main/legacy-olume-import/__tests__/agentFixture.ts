export function sdkHistory() {
  return [
    {
      type: 'user',
      uuid: 'u',
      _createdAt: 1000,
      message: { content: [{ type: 'text', text: '合成问题' }] },
    },
    {
      type: 'assistant',
      uuid: 'a',
      _createdAt: 1001,
      message: {
        content: [
          { type: 'thinking', thinking: '历史思考' },
          { type: 'tool_use', id: 'call', name: 'Read', input: { file_path: '/never-read' } },
        ],
      },
    },
    {
      type: 'user',
      uuid: 'r',
      _createdAt: 1002,
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'call', is_error: true, content: '历史失败' },
        ],
      },
    },
    {
      type: 'result',
      subtype: 'error_during_execution',
      terminal_reason: 'cancelled',
      errors: ['已取消'],
    },
  ];
}
