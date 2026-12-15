import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RouterDeps, type RouterEnv, handleRequest } from '../../src/http/router';
import { NOW, seed } from '../db/helpers';
import { CHAT_ID, fakeBot } from '../telegram/helpers';

/** Valor de teste, não é segredo de verdade. */
const SECRET = 'secret-de-teste-'.padEnd(40, 'x');

function setup(envOverrides: Partial<RouterEnv> = {}) {
	const telegram = fakeBot();
	const deps: RouterDeps = {
		checker: {
			checkOne: async () => {
				throw new Error('este teste não checa');
			},
			checkStoreOne: async () => {
				throw new Error('este teste não checa');
			},
			runDaily: async () => {
				throw new Error('este teste não roda a tarefa diária');
			},
			runDue: async () => {
				throw new Error('este teste não checa');
			},
			preview: async () => {
				throw new Error('este teste não checa');
			},
		},
		now: () => NOW,
		notify: telegram.bot.send,
		bot: telegram.bot,
	};
	const routerEnv: RouterEnv = {
		DB: env.DB,
		CHECKER: env.CHECKER,
		TELEGRAM_CHAT_ID: CHAT_ID,
		TELEGRAM_WEBHOOK_SECRET: SECRET,
		...envOverrides,
	};
	const post = (body: unknown, { secret = SECRET as string | null, method = 'POST' } = {}) => {
		const headers: Record<string, string> = { 'Content-Type': 'application/json' };
		if (secret !== null) headers['X-Telegram-Bot-Api-Secret-Token'] = secret;
		const init: RequestInit = {
			method,
			headers,
			...(method === 'POST' && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
		};
		return handleRequest(new Request('https://example.com/telegram/webhook', init), routerEnv, deps);
	};
	return { ...telegram, post };
}

function textUpdate(text: string, chatId: number | string = Number(CHAT_ID), updateId = 1) {
	return { update_id: updateId, message: { message_id: 9, date: 0, chat: { id: chatId, type: 'private' }, text } };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('POST /telegram/webhook', () => {
	it('com o secret certo, roda o comando e responde 200', async () => {
		await seed(env.DB);
		const { post, sent } = setup();
		const response = await post(textUpdate('/lista'));
		expect(response.status).toBe(200);
		expect(sent).toHaveLength(1);
		expect(sent[0].html).toContain('Calça de teste');
	});

	it('sem o header, com o secret errado ou sem secret configurado: 401, e nada roda', async () => {
		const { post, sent } = setup();
		expect((await post(textUpdate('/lista'), { secret: null })).status).toBe(401);
		expect((await post(textUpdate('/lista'), { secret: `${SECRET}y` })).status).toBe(401);
		expect((await setup({ TELEGRAM_WEBHOOK_SECRET: undefined }).post(textUpdate('/lista'), { secret: '' })).status).toBe(401);
		// Secret curto demais não abre a rota, nem com o header igual.
		expect((await setup({ TELEGRAM_WEBHOOK_SECRET: 'curto' }).post(textUpdate('/lista'), { secret: 'curto' })).status).toBe(401);
		expect(sent).toEqual([]);
	});

	it('só aceita POST', async () => {
		const { post } = setup();
		const response = await post(null, { method: 'GET' });
		expect(response.status).toBe(405);
		expect(response.headers.get('Allow')).toBe('POST');
	});

	it('update de outro chat é ignorado em silêncio, com 200', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { post, sent } = setup();
		expect((await post(textUpdate('/lista', 987654321))).status).toBe(200);
		expect(sent).toEqual([]);
		expect(warn).toHaveBeenCalledWith({ message: 'update de outro chat ignorado' });
	});

	it('corpo que não é JSON ou update que o bot não trata: 200, sem resposta no chat', async () => {
		const { post, sent } = setup();
		expect((await post('{quebrado')).status).toBe(200);
		expect((await post({ update_id: 1, edited_message: { message_id: 1, chat: { id: 0 } } })).status).toBe(200);
		expect(sent).toEqual([]);
	});

	it('o mesmo update chegando de novo roda uma vez só', async () => {
		await seed(env.DB);
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const { post, sent } = setup();
		expect((await post(textUpdate('/lista', Number(CHAT_ID), 500))).status).toBe(200);
		expect((await post(textUpdate('/lista', Number(CHAT_ID), 500))).status).toBe(200);
		expect(sent).toHaveLength(1);
		expect(log).toHaveBeenCalledWith({ message: 'update repetido ignorado', updateId: 500 });
		// Outro update, com outro número, roda normalmente.
		expect((await post(textUpdate('/lista', Number(CHAT_ID), 501))).status).toBe(200);
		expect(sent).toHaveLength(2);
	});

	it('erro no comando vai para o log e para o chat, e a resposta continua 200', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { post, sent } = setup({ DB: undefined as unknown as D1Database });
		const response = await post(textUpdate('/lista'));
		expect(response.status).toBe(200);
		expect(error).toHaveBeenCalledWith(expect.objectContaining({ message: 'comando falhou' }));
		expect(sent).toHaveLength(1);
		expect(sent[0].html).toMatch(/^Deu erro ao processar: /);
	});
});
