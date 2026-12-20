import {
  createSearchWebTool,
  DEFAULT_EMPTY_WEB_SEARCH_QUERY_RESULT,
  EmptyDialogueResponseError,
  ILLMToolDialogueClient,
  IWebSearchProvider,
  PersonaToolRegistry,
  runToolDialogueLoop,
  SEARCH_WEB_TOOL_DECLARATION,
  SEARCH_WEB_TOOL_NAME,
  ToolDefinition,
} from '../src';

describe('@rebecca/tools multi-provider contracts and dialogue orchestration', () => {
  describe('createSearchWebTool and SEARCH_WEB_TOOL_DECLARATION', () => {
    it('defines standard JSON Schema types without provider-specific enum casing', () => {
      expect(SEARCH_WEB_TOOL_DECLARATION).toEqual({
        name: SEARCH_WEB_TOOL_NAME,
        description: expect.any(String),
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: expect.any(String),
            },
          },
          required: ['query'],
        },
      });
      expect(SEARCH_WEB_TOOL_DECLARATION.description).toContain('breaking news');
      expect(SEARCH_WEB_TOOL_DECLARATION.description).toContain('DO NOT call this tool');
    });

    it('invokes IWebSearchProvider or callbacks and supports custom empty-query fallback text', async () => {
      const provider: IWebSearchProvider = {
        search: jest.fn(async (q: string) => `provider:${q}`),
      };
      const objectTool = createSearchWebTool(provider);

      expect(await objectTool.execute({ query: '  type-safe sdk  ' })).toEqual({
        result: 'provider:type-safe sdk',
      });
      expect(provider.search).toHaveBeenCalledWith('type-safe sdk');

      expect(await objectTool.execute({ query: '   ' })).toEqual({
        result: DEFAULT_EMPTY_WEB_SEARCH_QUERY_RESULT,
      });
      expect(await objectTool.execute(undefined)).toEqual({
        result: DEFAULT_EMPTY_WEB_SEARCH_QUERY_RESULT,
      });

      const customFallbackTool = createSearchWebTool(async (q) => `fn:${q}`, {
        emptyQueryResult: 'Search query was empty.',
      });
      expect(await customFallbackTool.execute({ query: '' })).toEqual({
        result: 'Search query was empty.',
      });
      expect(await customFallbackTool.execute({ query: 'hello' })).toEqual({ result: 'fn:hello' });
    });
  });

  describe('PersonaToolRegistry', () => {
    it('enforces unique non-empty names and dispatches registered executors', async () => {
      const registry = new PersonaToolRegistry();
      expect(registry.getDeclarations()).toEqual([]);

      expect(() =>
        registry.register({
          declaration: {
            ...SEARCH_WEB_TOOL_DECLARATION,
            name: '   ',
          },
          execute: async () => ({}),
        }),
      ).toThrow('Cannot register tool with an empty name');

      const searchTool = createSearchWebTool(async (q) => `hit:${q}`);
      registry.register(searchTool);

      expect(registry.has(SEARCH_WEB_TOOL_NAME)).toBe(true);
      expect(registry.has('unknown_tool')).toBe(false);
      expect(registry.has(undefined)).toBe(false);
      expect(registry.getDeclarations()).toEqual([SEARCH_WEB_TOOL_DECLARATION]);

      expect(() => registry.register(searchTool)).toThrow('Tool "search_web" is already registered');
      await expect(registry.execute('missing', {})).rejects.toThrow('Unknown tool requested: "missing"');
      expect(await registry.execute(SEARCH_WEB_TOOL_NAME, { query: 'test' })).toEqual({
        result: 'hit:test',
      });
    });
  });

  describe('runToolDialogueLoop', () => {
    it('dispatches multiple tool calls through ILLMToolDialogueClient using neutral assistant role and call IDs', async () => {
      const timeTool: ToolDefinition = {
        declaration: {
          name: 'get_time',
          description: 'Gets time',
          parameters: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
        execute: async () => ({ now: '12:00' }),
      };

      const registry = new PersonaToolRegistry()
        .register(createSearchWebTool(async (q) => `searched:${q}`))
        .register(timeTool);

      const client: ILLMToolDialogueClient = {
        generateStep: jest
          .fn()
          .mockResolvedValueOnce({
            toolCalls: [
              { id: 'call_azure_1', name: SEARCH_WEB_TOOL_NAME, args: { query: 'latest SDK' } },
              { id: 'call_azure_2', name: 'get_time', args: {} },
            ],
            opaqueProviderTurn: { role: 'assistant', tool_calls: [{ id: 'call_azure_1' }] },
          })
          .mockResolvedValueOnce({
            text: ' {"reply":"Final Answer"} ',
          }),
      };

      const parseOutput = jest.fn((raw: string, afterTool: boolean) => ({
        parsed: JSON.parse(raw),
        afterTool,
      }));

      const result = await runToolDialogueLoop({
        initialTurns: [
          { role: 'user', text: 'Hi' },
          { role: 'assistant', text: 'Hello' },
        ],
        userInput: 'Check the latest SDK and time',
        toolRegistry: registry,
        client,
        parseOutput,
      });

      expect(result).toEqual({
        parsed: { reply: 'Final Answer' },
        afterTool: true,
      });
      expect(parseOutput).toHaveBeenCalledWith('{"reply":"Final Answer"}', true);
      expect(client.generateStep).toHaveBeenCalledTimes(2);

      const secondCtx = (client.generateStep as jest.Mock).mock.calls[1][0];
      expect(secondCtx.declarations).toEqual([]);
      expect(secondCtx.rounds).toEqual([
        {
          opaqueProviderTurn: { role: 'assistant', tool_calls: [{ id: 'call_azure_1' }] },
          calls: [
            { id: 'call_azure_1', name: SEARCH_WEB_TOOL_NAME, args: { query: 'latest SDK' } },
            { id: 'call_azure_2', name: 'get_time', args: {} },
          ],
          outcomes: [
            { id: 'call_azure_1', name: SEARCH_WEB_TOOL_NAME, result: { result: 'searched:latest SDK' } },
            { id: 'call_azure_2', name: 'get_time', result: { now: '12:00' } },
          ],
        },
      ]);
    });

    it('handles callback steps, zero rounds, unregistered tool calls, and EmptyDialogueResponseError', async () => {
      const registry = new PersonaToolRegistry().register(
        createSearchWebTool(async () => 'result'),
      );

      const directStep = jest
        .fn()
        .mockResolvedValueOnce({ toolCalls: [{ name: 'unregistered' }], text: 'Fallback' })
        .mockResolvedValueOnce({ text: '   ' });

      const zeroRoundClient = jest.fn().mockResolvedValue({ text: 'Direct' });
      for (const nonPositiveRounds of [0, 0.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(
          await runToolDialogueLoop({
            initialTurns: [],
            userInput: 'Ping',
            toolRegistry: registry,
            maxToolRounds: nonPositiveRounds,
            client: zeroRoundClient,
            parseOutput: (raw, afterTool) => ({ raw, afterTool }),
          }),
        ).toEqual({ raw: 'Direct', afterTool: false });
      }
      expect(zeroRoundClient).toHaveBeenCalledTimes(5);

      expect(
        await runToolDialogueLoop({
          initialTurns: [],
          userInput: 'Ping',
          toolRegistry: registry,
          client: directStep,
          parseOutput: (raw, afterTool) => ({ raw, afterTool }),
        }),
      ).toEqual({ raw: 'Fallback', afterTool: false });

      await expect(
        runToolDialogueLoop({
          initialTurns: [],
          userInput: 'Ping',
          client: directStep,
          parseOutput: (raw) => raw,
        }),
      ).rejects.toThrow(EmptyDialogueResponseError);

      const emptyDuringToolRound = jest
        .fn()
        .mockResolvedValueOnce({ text: '' })
        .mockResolvedValueOnce({ toolCalls: [{ name: SEARCH_WEB_TOOL_NAME, args: { query: 'q' } }] })
        .mockResolvedValueOnce({ text: '   ' });

      await expect(
        runToolDialogueLoop({
          initialTurns: [],
          userInput: 'Ping',
          toolRegistry: registry,
          client: emptyDuringToolRound,
          parseOutput: (raw) => raw,
        }),
      ).rejects.toMatchObject({ afterToolExecution: false });

      await expect(
        runToolDialogueLoop({
          initialTurns: [],
          userInput: 'Ping',
          toolRegistry: registry,
          client: emptyDuringToolRound,
          parseOutput: (raw) => raw,
        }),
      ).rejects.toMatchObject({ afterToolExecution: true });
    });

    it('supports pure tryAcceptStepOutput fast path vs formal finalStep synthesis preserving tool rounds', async () => {
      const registry = new PersonaToolRegistry().register(
        createSearchWebTool(async (q) => `found:${q}`),
      );

      const fastClient = jest.fn().mockResolvedValueOnce({
        text: '{"thought":"t","reply":"direct"}',
      });
      const tryAccept = (raw: string) => {
        try {
          const obj = JSON.parse(raw) as { thought?: string; reply?: string };
          return obj.thought && obj.reply ? { thought: obj.thought, reply: obj.reply } : undefined;
        } catch {
          return undefined;
        }
      };

      const fastRes = await runToolDialogueLoop({
        initialTurns: [],
        userInput: 'Hi',
        toolRegistry: registry,
        maxToolRounds: 2,
        client: fastClient,
        tryAcceptStepOutput: tryAccept,
        parseOutput: () => ({ thought: 'never', reply: 'never' }),
      });
      expect(fastRes).toEqual({ thought: 't', reply: 'direct' });
      expect(fastClient).toHaveBeenCalledTimes(1);

      const fallbackClient = jest
        .fn()
        .mockResolvedValueOnce({
          opaqueProviderTurn: { role: 'model', parts: [{ functionCall: { name: SEARCH_WEB_TOOL_NAME } }] },
          toolCalls: [{ id: 'c1', name: SEARCH_WEB_TOOL_NAME, args: { query: 'weather' } }],
        })
        .mockResolvedValueOnce({
          text: 'Plain prose without JSON schema',
        })
        .mockResolvedValueOnce({
          text: '{"thought":"rainy","reply":"Carry an umbrella!"}',
        });

      const parseOutput = jest.fn((raw: string, afterToolExecution: boolean) => ({
        ...(JSON.parse(raw) as { thought: string; reply: string }),
        afterToolExecution,
      }));

      const synthesizedRes = await runToolDialogueLoop({
        initialTurns: [],
        userInput: 'Weather?',
        toolRegistry: registry,
        maxToolRounds: 2,
        client: fallbackClient,
        tryAcceptStepOutput: tryAccept,
        parseOutput,
      });

      expect(synthesizedRes).toEqual({
        thought: 'rainy',
        reply: 'Carry an umbrella!',
        afterToolExecution: true,
      });
      expect(fallbackClient).toHaveBeenCalledTimes(3);
      expect(fallbackClient.mock.calls[2][0].declarations).toEqual([]);
      expect(fallbackClient.mock.calls[2][0].rounds).toHaveLength(1);
    });

    it('executes tools sequentially by default and concurrently via Promise.allSettled when parallelToolExecution=true', async () => {
      let resolveFirst!: (value: Record<string, unknown>) => void;
      let resolveSecond!: (value: Record<string, unknown>) => void;
      const executionEvents: string[] = [];

      const toolA: ToolDefinition = {
        declaration: {
          name: 'tool_a',
          description: 'Slow tool',
          parameters: { type: 'object', properties: {}, required: [] },
        },
        execute: () => {
          executionEvents.push('start:a');
          return new Promise<Record<string, unknown>>((resolve) => {
            resolveFirst = resolve;
          });
        },
      };
      const toolB: ToolDefinition = {
        declaration: {
          name: 'tool_b',
          description: 'Fast tool',
          parameters: { type: 'object', properties: {}, required: [] },
        },
        execute: () => {
          executionEvents.push('start:b');
          return new Promise<Record<string, unknown>>((resolve) => {
            resolveSecond = resolve;
          });
        },
      };

      const registry = new PersonaToolRegistry().register(toolA).register(toolB);
      const client = jest
        .fn()
        .mockResolvedValueOnce({
          toolCalls: [
            { id: 'call_1', name: 'tool_a', args: {} },
            { id: 'call_2', name: 'tool_b', args: {} },
          ],
        })
        .mockResolvedValueOnce({ text: 'done' });

      const loopPromise = runToolDialogueLoop({
        initialTurns: [],
        userInput: 'run both',
        toolRegistry: registry,
        maxToolRounds: 1,
        parallelToolExecution: true,
        client,
        parseOutput: (rawText) => rawText,
      });

      await Promise.resolve();
      // Both tools must start before either resolves (concurrent execution).
      expect(executionEvents).toEqual(['start:a', 'start:b']);

      // Resolve second before first to verify outcome order matches call declaration order.
      resolveSecond({ order: 2 });
      resolveFirst({ order: 1 });

      const output = await loopPromise;
      expect(output).toBe('done');
      expect(client).toHaveBeenCalledTimes(2);
      expect(client.mock.calls[1][0].rounds[0].outcomes).toEqual([
        { id: 'call_1', name: 'tool_a', result: { order: 1 } },
        { id: 'call_2', name: 'tool_b', result: { order: 2 } },
      ]);

      // Partial failure waits for sibling tool to settle before rethrowing.
      let siblingSettled = false;
      let finishSibling!: (v: Record<string, unknown>) => void;
      const failRegistry = new PersonaToolRegistry()
        .register({
          declaration: {
            name: 'failing_tool',
            description: 'Fails',
            parameters: { type: 'object', properties: {}, required: [] },
          },
          execute: async () => {
            throw new Error('Sibling boom');
          },
        })
        .register({
          declaration: {
            name: 'slow_sibling',
            description: 'Slow sibling',
            parameters: { type: 'object', properties: {}, required: [] },
          },
          execute: () =>
            new Promise<Record<string, unknown>>((resolve) => {
              finishSibling = (v) => {
                siblingSettled = true;
                resolve(v);
              };
            }),
        });
      let loopRejected = false;
      const failPromise = runToolDialogueLoop({
        initialTurns: [],
        userInput: 'fail test',
        toolRegistry: failRegistry,
        maxToolRounds: 1,
        parallelToolExecution: true,
        client: jest.fn().mockResolvedValueOnce({
          toolCalls: [
            { id: 'f1', name: 'failing_tool', args: {} },
            { id: 's1', name: 'slow_sibling', args: {} },
          ],
        }),
        parseOutput: (rawText) => rawText,
      }).catch((err) => {
        loopRejected = true;
        throw err;
      });
      await Promise.resolve();
      expect(loopRejected).toBe(false);
      finishSibling({ ok: true });
      await expect(failPromise).rejects.toThrow('Sibling boom');
      expect(siblingSettled).toBe(true);

      // Default (parallelToolExecution omitted/false) runs tools strictly sequentially.
      const seqLog: string[] = [];
      const seqRegistry = new PersonaToolRegistry()
        .register({
          declaration: {
            name: 'seq_1',
            description: 'First',
            parameters: { type: 'object', properties: {}, required: [] },
          },
          execute: async () => {
            seqLog.push('start:1');
            await Promise.resolve();
            seqLog.push('end:1');
            return { n: 1 };
          },
        })
        .register({
          declaration: {
            name: 'seq_2',
            description: 'Second',
            parameters: { type: 'object', properties: {}, required: [] },
          },
          execute: async () => {
            seqLog.push('start:2');
            seqLog.push('end:2');
            return { n: 2 };
          },
        });
      const seqOut = await runToolDialogueLoop({
        initialTurns: [],
        userInput: 'seq',
        toolRegistry: seqRegistry,
        maxToolRounds: 1,
        client: jest
          .fn()
          .mockResolvedValueOnce({
            toolCalls: [
              { id: 'sq1', name: 'seq_1', args: {} },
              { id: 'sq2', name: 'seq_2', args: {} },
            ],
          })
          .mockResolvedValueOnce({ text: 'seq-ok' }),
        parseOutput: (rawText) => rawText,
      });
      expect(seqOut).toBe('seq-ok');
      expect(seqLog).toEqual(['start:1', 'end:1', 'start:2', 'end:2']);
    });
  });
});
