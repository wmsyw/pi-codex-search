import { describe, expect, test } from "bun:test";

import codexSearchExtension from "../src/index.ts";

type ToolResult = {
	content: Array<{ type: string; text: string }>;
	details: Record<string, unknown>;
};

type RegisteredTool = {
	name: string;
	label: string;
	description: string;
	promptSnippet: string;
	promptGuidelines: string[];
	parameters: {
		type: string;
		additionalProperties: boolean;
		required: string[];
		properties: Record<string, Record<string, unknown>>;
	};
	execute: (
		toolCallId: string,
		params: Record<string, unknown>,
		signal: AbortSignal,
		onUpdate: ((update: unknown) => void) | undefined,
		context: unknown,
	) => Promise<ToolResult>;
};

function registerExtension(): RegisteredTool[] {
	const tools: RegisteredTool[] = [];
	const host = {
		registerTool(tool: RegisteredTool) {
			tools.push(tool);
		},
	};

	codexSearchExtension(host as never);
	return tools;
}

describe("codex_search extension", () => {
	test("registers one tool and wires a Pi provider context through search execution", async () => {
		const tools = registerExtension();
		expect(tools).toHaveLength(1);

		const [tool] = tools;
		expect(tool).toBeDefined();
		expect(tool.name).toBe("codex_search");
		expect(tool.label).toBe("Codex Search");
		expect(tool.description).toContain("gpt-5.6-luna");
		expect(tool.promptSnippet).toContain("Codex Search");
		expect(tool.promptGuidelines).toEqual([
			"Use codex_search for current external information, and cite source URLs returned in its output or results.",
		]);

		const schema = tool.parameters;
		expect(schema.type).toBe("object");
		expect(schema.additionalProperties).toBe(false);
		expect(schema.required).toEqual(["query"]);
		expect(Object.keys(schema.properties).sort()).toEqual([
			"domains",
			"query",
			"recencyDays",
			"responseLength",
		]);
		expect(schema.properties.query).toMatchObject({
			type: "string",
			minLength: 1,
			description: "The web search query.",
		});
		expect(schema.properties.domains).toMatchObject({
			type: "array",
			maxItems: 20,
			description: "Restrict results to these domains.",
			items: { type: "string", minLength: 1 },
		});
		expect(schema.properties.recencyDays).toMatchObject({
			type: "integer",
			minimum: 1,
			description: "Restrict results to the last number of days.",
		});
		expect(schema.properties.responseLength.description).toBe(
			"Desired search response length.",
		);
		expect(schema.properties.responseLength.anyOf).toEqual([
			{ const: "short", type: "string" },
			{ const: "medium", type: "string" },
			{ const: "long", type: "string" },
		]);

		const originalFetch = globalThis.fetch;
		const requests: Array<{
			input: Parameters<typeof fetch>[0];
			init: Parameters<typeof fetch>[1];
		}> = [];
		const results = [
			{
				title: "Example source",
				url: "https://source.example/article",
			},
		];

		globalThis.fetch = (async (
			input: Parameters<typeof fetch>[0],
			init?: Parameters<typeof fetch>[1],
		) => {
			requests.push({ input, init });
			return new Response(
				JSON.stringify({
					output: "A synthesized answer with a cited source.",
					results,
				}),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			);
		}) as typeof fetch;

		try {
			const updates: unknown[] = [];
			const controller = new AbortController();
			const context = {
				model: {
					api: "openai-responses",
					id: "gpt-5-search",
					provider: "openai",
					baseUrl: "https://api.example.test/v1/responses/",
					headers: { "x-model-header": "model-value" },
				},
				modelRegistry: {
					async getProviderAuth(provider: string) {
						expect(provider).toBe("openai");
						return {
							headers: { "x-resolved-header": "resolved-value" },
						};
					},
				},
			};

			const result = await tool.execute(
				"tool-call-1",
				{
					query: "What changed today?",
					domains: ["source.example"],
					recencyDays: 3,
					responseLength: "long",
				},
				controller.signal,
				(update) => updates.push(update),
				context,
			);

			expect(updates).toEqual([
				{
					content: [{ type: "text", text: "Searching current external sources…" }],
					details: {},
				},
			]);
			expect(requests).toHaveLength(1);
			expect(String(requests[0]?.input)).toBe("https://api.example.test/v1/alpha/search");
			expect(requests[0]?.init?.method).toBe("POST");
			expect(requests[0]?.init?.signal).toBe(controller.signal);

			const headers = new Headers(requests[0]?.init?.headers);
			expect(headers.get("content-type")).toBe("application/json");
			expect(headers.get("x-model-header")).toBe("model-value");
			expect(headers.get("x-resolved-header")).toBe("resolved-value");
			expect(headers.has("authorization")).toBe(false);

			const payload = JSON.parse(String(requests[0]?.init?.body)) as Record<string, unknown>;
			expect(payload).toEqual({
				id: expect.any(String),
				model: "gpt-5.6-luna",
				input: "What changed today?",
				commands: {
					search_query: [
						{
							q: "What changed today?",
							domains: ["source.example"],
							recency: 3,
						},
					],
					response_length: "long",
				},
				settings: {
					allowed_callers: ["direct"],
					external_web_access: true,
				},
				max_output_tokens: 8000,
			});
			expect(result.content).toEqual([
				{ type: "text", text: "A synthesized answer with a cited source." },
			]);
			expect(result.details).toEqual({
				provider: "openai",
				model: "gpt-5.6-luna",
				results,
			});
			expect(result.details).not.toHaveProperty("apiKey");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("searches via a catalog responses model when the active model uses another API", async () => {
		const [tool] = registerExtension();
		const originalFetch = globalThis.fetch;
		const requests: Array<{ input: Parameters<typeof fetch>[0]; init?: Parameters<typeof fetch>[1] }> = [];

		globalThis.fetch = (async (
			input: Parameters<typeof fetch>[0],
			init?: Parameters<typeof fetch>[1],
		) => {
			requests.push({ input, init });
			return new Response(JSON.stringify({ output: "Answer from the responses catalog model." }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}) as typeof fetch;

		try {
			const context = {
				model: {
					api: "anthropic-messages",
					id: "claude-chat",
					provider: "anthropic",
					baseUrl: "https://api.anthropic.test/v1",
				},
				modelRegistry: {
					getAvailable: () => [
						{
							api: "openai-responses",
							id: "gpt-5.6-luna",
							provider: "openai",
							baseUrl: "https://api.example.test/v1",
						},
					],
					async getProviderAuth(provider: string) {
						expect(provider).toBe("openai");
						return { apiKey: "catalog-key" };
					},
				},
			};

			const result = await tool.execute(
				"tool-call-3",
				{ query: "What changed?" },
				new AbortController().signal,
				undefined,
				context,
			);

			expect(requests).toHaveLength(1);
			expect(String(requests[0]?.input)).toBe("https://api.example.test/v1/alpha/search");
			const payload = JSON.parse(String(requests[0]?.init?.body)) as Record<string, unknown>;
			expect(payload.model).toBe("gpt-5.6-luna");
			const headers = new Headers(requests[0]?.init?.headers);
			expect(headers.get("authorization")).toBe("Bearer catalog-key");
			expect(result.details).toEqual({
				provider: "openai",
				model: "gpt-5.6-luna",
				results: undefined,
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
