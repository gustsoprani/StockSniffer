import { describe, expect, it } from 'vitest';
import { TelegramError, notifierFromEnv, telegramNotifier } from '../../src/telegram/client';

/** Valor de teste, não é segredo de verdade. */
const TOKEN = '123456:token-de-teste';

function fakeFetch(response: Response | (() => Promise<Response>)) {
	const calls: Array<{ url: string; init: RequestInit }> = [];
	const fetcher = (async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		return typeof response === 'function' ? response() : response;
	}) as unknown as typeof fetch;
	return { fetcher, calls };
}

describe('telegramNotifier', () => {
	it('manda sendMessage em HTML, sem prévia de link e com os botões', async () => {
		const { fetcher, calls } = fakeFetch(Response.json({ ok: true, result: {} }));
		const notify = telegramNotifier({ token: TOKEN, chatId: '42', fetcher });
		await notify({
			html: '<b>Oi</b>',
			buttons: [
				[
					{ text: 'Abrir na loja', url: 'https://loja.example/p' },
					{ text: 'Pausar', callbackData: 'pause:7' },
				],
			],
		});

		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
		expect(calls[0].init.method).toBe('POST');
		expect(JSON.parse(calls[0].init.body as string)).toEqual({
			chat_id: '42',
			text: '<b>Oi</b>',
			parse_mode: 'HTML',
			link_preview_options: { is_disabled: true },
			reply_markup: {
				inline_keyboard: [
					[
						{ text: 'Abrir na loja', url: 'https://loja.example/p' },
						{ text: 'Pausar', callback_data: 'pause:7' },
					],
				],
			},
		});
	});

	it('sem botões, não manda reply_markup', async () => {
		const { fetcher, calls } = fakeFetch(Response.json({ ok: true }));
		await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'oi' });
		expect(JSON.parse(calls[0].init.body as string)).not.toHaveProperty('reply_markup');
	});

	it('recusa do Telegram vira TelegramError com a descrição', async () => {
		const { fetcher } = fakeFetch(Response.json({ ok: false, description: 'Bad Request: chat not found' }, { status: 400 }));
		const notify = telegramNotifier({ token: TOKEN, chatId: '42', fetcher });
		await expect(notify({ html: 'oi' })).rejects.toThrow(
			new TelegramError('o Telegram recusou a mensagem (HTTP 400): Bad Request: chat not found'),
		);
	});

	it('resposta que não é JSON também é recusa', async () => {
		const { fetcher } = fakeFetch(new Response('<html>erro</html>', { status: 502 }));
		await expect(telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'oi' })).rejects.toThrow('HTTP 502): sem descrição');
	});

	it('erro de rede não repete a mensagem original, que pode ter a URL com o token', async () => {
		const { fetcher } = fakeFetch(async () => {
			throw new TypeError(`falhou https://api.telegram.org/bot${TOKEN}/sendMessage`);
		});
		const error = await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'oi' }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(TelegramError);
		expect((error as Error).message).toBe('falha de rede ao falar com o Telegram');
		expect((error as Error).message).not.toContain(TOKEN);
	});

	it('desiste depois do tempo máximo', async () => {
		const fetcher = ((_url: string, init: RequestInit) =>
			new Promise((_resolve, reject) => {
				init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
			})) as unknown as typeof fetch;
		const notify = telegramNotifier({ token: TOKEN, chatId: '42', fetcher, timeoutMs: 20 });
		await expect(notify({ html: 'oi' })).rejects.toThrow('o Telegram não respondeu em 20 ms');
	});
});

describe('notifierFromEnv', () => {
	it('sem os secrets, cada envio falha dizendo o que falta', async () => {
		await expect(notifierFromEnv({})({ html: 'oi' })).rejects.toThrow('TELEGRAM_TOKEN ou TELEGRAM_CHAT_ID não configurado');
		await expect(notifierFromEnv({ TELEGRAM_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '' })({ html: 'oi' })).rejects.toThrow(TelegramError);
	});
});
