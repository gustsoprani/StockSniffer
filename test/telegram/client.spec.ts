import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	CAPTION_MAX_LENGTH,
	TelegramError,
	botFromEnv,
	getWebhookInfo,
	notifierFromEnv,
	setMyCommands,
	telegramBot,
	telegramNotifier,
	updateMenuFromEnv,
	webhookInfoFromEnv,
} from '../../src/telegram/client';
import { MENU } from '../../src/telegram/menu';

/** Valor de teste, não é segredo de verdade. */
const TOKEN = '123456:token-de-teste';
const PHOTO = 'https://cdn.example/calca.jpg';

type Reply = () => Response | Promise<Response>;

type ApiMethod =
	| 'sendMessage'
	| 'sendRichMessage'
	| 'sendPhoto'
	| 'answerCallbackQuery'
	| 'editMessageReplyMarkup'
	| 'editMessageText'
	| 'getWebhookInfo'
	| 'setMyCommands';

/** fetch falso que responde por método da API (`sendMessage`, `sendPhoto`...) e guarda as chamadas. */
function fakeFetch(replies: Partial<Record<ApiMethod, Reply>>) {
	const calls: Array<{ method: string; url: string; init: RequestInit; body: Record<string, unknown> }> = [];
	const fetcher = (async (url: string, init: RequestInit) => {
		const method = url.slice(url.lastIndexOf('/') + 1) as ApiMethod;
		calls.push({ method, url, init, body: JSON.parse(init.body as string) });
		const reply = replies[method];
		if (!reply) throw new Error(`método inesperado: ${method}`);
		return reply();
	}) as unknown as typeof fetch;
	return { fetcher, calls };
}

const ok: Reply = () => Response.json({ ok: true, result: {} });
const refused =
	(status: number, description: string): Reply =>
	() =>
		Response.json({ ok: false, description }, { status });

afterEach(() => {
	vi.restoreAllMocks();
});

describe('telegramNotifier: texto', () => {
	it('manda sendMessage em HTML, sem prévia de link e com os botões', async () => {
		const { fetcher, calls } = fakeFetch({ sendMessage: ok });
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
		expect(calls[0].body).toEqual({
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
		const { fetcher, calls } = fakeFetch({ sendMessage: ok });
		await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'oi' });
		expect(calls[0].body).not.toHaveProperty('reply_markup');
	});

	it('botão com estilo e campo de resposta aberto', async () => {
		const { fetcher, calls } = fakeFetch({ sendMessage: ok });
		const notify = telegramNotifier({ token: TOKEN, chatId: '42', fetcher });
		await notify({ html: 'Remover?', buttons: [[{ text: 'Remover', callbackData: 'remove:7', style: 'danger' }]] });
		await notify({ html: 'Quanto?', replyPlaceholder: '189,90' });
		expect(calls.map((c) => c.body.reply_markup)).toEqual([
			{ inline_keyboard: [[{ text: 'Remover', callback_data: 'remove:7', style: 'danger' }]] },
			{ force_reply: true, input_field_placeholder: '189,90' },
		]);
	});

	it('recusa do Telegram vira TelegramError com a descrição e o status', async () => {
		const { fetcher } = fakeFetch({ sendMessage: refused(400, 'Bad Request: chat not found') });
		const error = await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'oi' }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(TelegramError);
		expect(error).toMatchObject({ message: 'o Telegram recusou a mensagem (HTTP 400): Bad Request: chat not found', status: 400 });
		expect((error as TelegramError).retryAfterMs).toBeUndefined();
	});

	it('no limite de envio (429), guarda quanto o Telegram pediu para esperar', async () => {
		const tooMany = () =>
			Response.json({ ok: false, description: 'Too Many Requests: retry after 35', parameters: { retry_after: 35 } }, { status: 429 });
		const { fetcher } = fakeFetch({ sendMessage: tooMany });
		const error = await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'oi' }).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(TelegramError);
		expect(error).toMatchObject({ status: 429, retryAfterMs: 35_000 });
	});

	it('resposta que não é JSON também é recusa', async () => {
		const { fetcher } = fakeFetch({ sendMessage: () => new Response('<html>erro</html>', { status: 502 }) });
		await expect(telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'oi' })).rejects.toThrow('HTTP 502): sem descrição');
	});

	it('erro de rede não repete a mensagem original, que pode ter a URL com o token', async () => {
		const { fetcher } = fakeFetch({
			sendMessage: async () => {
				throw new TypeError(`falhou https://api.telegram.org/bot${TOKEN}/sendMessage`);
			},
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

describe('telegramNotifier: prévia de link', () => {
	it('com previewUrl, a foto vem como prévia e a mensagem continua de texto', async () => {
		const { fetcher, calls } = fakeFetch({ sendMessage: ok });
		await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'Cartão', previewUrl: PHOTO });
		expect(calls.map((c) => c.method)).toEqual(['sendMessage']);
		expect(calls[0].body.link_preview_options).toEqual({ url: PHOTO, prefer_large_media: true, show_above_text: true });
	});
});

describe('formato rico', () => {
	const TABLE = '<table compact striped><tr><td>1</td></tr></table>';
	const message = { html: 'em linhas', richHtml: `<p>Histórico</p>${TABLE}`, buttons: [[{ text: 'Voltar', callbackData: 'pv:1:0' }]] };
	const markup = { reply_markup: { inline_keyboard: [[{ text: 'Voltar', callback_data: 'pv:1:0' }]] } };
	const rich = { rich_message: { html: message.richHtml, skip_entity_detection: true } };
	const plain = { text: 'em linhas', parse_mode: 'HTML', link_preview_options: { is_disabled: true } };

	it('com richHtml, manda sendRichMessage com os botões', async () => {
		const { fetcher, calls } = fakeFetch({ sendRichMessage: ok });
		await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ ...message, silent: true });
		expect(calls.map((c) => [c.method, c.body])).toEqual([
			['sendRichMessage', { chat_id: '42', ...rich, ...markup, disable_notification: true }],
		]);
	});

	it('a edição troca o texto pelo formato rico na mesma mensagem', async () => {
		const { fetcher, calls } = fakeFetch({ editMessageText: ok });
		await telegramBot({ token: TOKEN, chatId: '42', fetcher }).editText(77, message);
		expect(calls.map((c) => c.body)).toEqual([{ chat_id: '42', message_id: 77, ...rich, ...markup }]);
	});

	it('recusado (HTTP 400): manda o texto e avisa no log', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { fetcher, calls } = fakeFetch({ sendRichMessage: refused(400, "Bad Request: can't parse rich message"), sendMessage: ok });
		await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })(message);
		expect(calls.map((c) => c.method)).toEqual(['sendRichMessage', 'sendMessage']);
		expect(calls[1].body).toEqual({ chat_id: '42', ...plain, ...markup });
		expect(warn).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'formato rico recusado pelo Telegram', error: expect.stringContaining("can't parse") }),
		);
	});

	it('recusado na edição: edita com o texto', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const replies = [refused(400, "Bad Request: can't parse rich message"), ok];
		const { fetcher, calls } = fakeFetch({ editMessageText: () => replies.shift()!() });
		await telegramBot({ token: TOKEN, chatId: '42', fetcher }).editText(77, message);
		expect(calls[1].body).toEqual({ chat_id: '42', message_id: 77, ...plain, ...markup });
	});

	it('editar para a mesma tabela não é recusa: não troca pelo texto', async () => {
		const { fetcher, calls } = fakeFetch({ editMessageText: refused(400, 'Bad Request: message is not modified') });
		await telegramBot({ token: TOKEN, chatId: '42', fetcher }).editText(77, message);
		expect(calls).toHaveLength(1);
	});

	it('outros erros não tentam o texto', async () => {
		const { fetcher, calls } = fakeFetch({ sendRichMessage: refused(429, 'Too Many Requests'), sendMessage: ok });
		await expect(telegramNotifier({ token: TOKEN, chatId: '42', fetcher })(message)).rejects.toThrow(TelegramError);
		expect(calls.map((c) => c.method)).toEqual(['sendRichMessage']);
	});

	it('no robô de teste, a marca entra no primeiro parágrafo', async () => {
		const { fetcher, calls } = fakeFetch({ sendRichMessage: ok, editMessageText: ok });
		const bot = telegramBot({ token: TOKEN, chatId: '42', fetcher, testing: true });
		await bot.send(message);
		await bot.editText(77, message);
		const marked = { html: `<p>[teste] Histórico</p>${TABLE}`, skip_entity_detection: true };
		expect(calls.map((c) => c.body.rich_message)).toEqual([marked, marked]);
	});
});

describe('telegramNotifier: foto', () => {
	it('com photoUrl, manda sendPhoto com o texto como legenda e os mesmos botões', async () => {
		const { fetcher, calls } = fakeFetch({ sendPhoto: ok });
		await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({
			html: '<b>Calça</b>',
			photoUrl: PHOTO,
			buttons: [[{ text: 'Abrir na loja', url: 'https://loja.example/p' }]],
		});

		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/sendPhoto`);
		expect(calls[0].body).toEqual({
			chat_id: '42',
			photo: PHOTO,
			caption: '<b>Calça</b>',
			parse_mode: 'HTML',
			reply_markup: { inline_keyboard: [[{ text: 'Abrir na loja', url: 'https://loja.example/p' }]] },
		});
	});

	it('foto recusada (HTTP 400): manda de novo só com o texto e avisa no log', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { fetcher, calls } = fakeFetch({
			sendPhoto: refused(400, 'Bad Request: wrong type of the web page content'),
			sendMessage: ok,
		});
		await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: '<b>Calça</b>', photoUrl: PHOTO });

		expect(calls.map((c) => c.method)).toEqual(['sendPhoto', 'sendMessage']);
		expect(calls[1].body).toMatchObject({ text: '<b>Calça</b>', parse_mode: 'HTML' });
		expect(warn).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'foto recusada pelo Telegram', photoUrl: PHOTO, error: expect.stringContaining('wrong type') }),
		);
	});

	it('se o texto também falhar, o erro é o do texto', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { fetcher } = fakeFetch({
			sendPhoto: refused(400, 'Bad Request: chat not found'),
			sendMessage: refused(400, 'Bad Request: chat not found'),
		});
		await expect(telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'oi', photoUrl: PHOTO })).rejects.toThrow(
			'o Telegram recusou a mensagem (HTTP 400): Bad Request: chat not found',
		);
	});

	it('outros erros na foto não tentam o texto', async () => {
		for (const sendPhoto of [
			refused(401, 'Unauthorized'),
			refused(429, 'Too Many Requests: retry after 5'),
			async () => {
				throw new TypeError('rede caiu');
			},
		]) {
			const { fetcher, calls } = fakeFetch({ sendPhoto, sendMessage: ok });
			await expect(telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'oi', photoUrl: PHOTO })).rejects.toThrow(
				TelegramError,
			);
			expect(calls.map((c) => c.method)).toEqual(['sendPhoto']);
		}
	});

	it('texto maior que o limite da legenda vai sem a foto', async () => {
		const { fetcher, calls } = fakeFetch({ sendPhoto: ok, sendMessage: ok });
		const notify = telegramNotifier({ token: TOKEN, chatId: '42', fetcher });
		await notify({ html: 'a'.repeat(CAPTION_MAX_LENGTH), photoUrl: PHOTO });
		await notify({ html: 'a'.repeat(CAPTION_MAX_LENGTH + 1), photoUrl: PHOTO });
		expect(calls.map((c) => c.method)).toEqual(['sendPhoto', 'sendMessage']);
	});
});

describe('notifierFromEnv', () => {
	it('sem os secrets, cada envio falha dizendo o que falta', async () => {
		await expect(notifierFromEnv({})({ html: 'oi' })).rejects.toThrow('TELEGRAM_TOKEN ou TELEGRAM_CHAT_ID não configurado');
		await expect(notifierFromEnv({ TELEGRAM_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '' })({ html: 'oi' })).rejects.toThrow(TelegramError);
	});
});

describe('robô de teste', () => {
	const secrets = { TELEGRAM_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '42' };

	it('com DEV_ROUTES=1, o texto, a legenda e a edição começam com [teste]', async () => {
		const { fetcher, calls } = fakeFetch({ sendMessage: ok, sendPhoto: ok, editMessageText: ok });
		vi.spyOn(globalThis, 'fetch').mockImplementation(fetcher);
		const bot = botFromEnv({ ...secrets, DEV_ROUTES: '1' });
		await bot.send({ html: '<b>Calça</b>' });
		await bot.send({ html: '<b>Calça</b>', photoUrl: PHOTO });
		await bot.editText(77, { html: '<b>Calça</b>' });
		expect(calls.map((c) => c.body.text ?? c.body.caption)).toEqual(Array(3).fill('[teste] <b>Calça</b>'));
	});

	it('a marca conta no limite da legenda', async () => {
		const { fetcher, calls } = fakeFetch({ sendMessage: ok, sendPhoto: ok });
		await telegramNotifier({ token: TOKEN, chatId: '42', fetcher, testing: true })({
			html: 'a'.repeat(CAPTION_MAX_LENGTH),
			photoUrl: PHOTO,
		});
		expect(calls.map((c) => c.method)).toEqual(['sendMessage']);
	});

	it.each([['0'], [undefined]])('com DEV_ROUTES=%s, a mensagem sai sem a marca', async (devRoutes) => {
		const { fetcher, calls } = fakeFetch({ sendMessage: ok });
		vi.spyOn(globalThis, 'fetch').mockImplementation(fetcher);
		await botFromEnv({ ...secrets, DEV_ROUTES: devRoutes }).send({ html: 'oi' });
		expect(calls[0].body.text).toBe('oi');
	});
});

describe('telegramBot', () => {
	it('answerCallback responde ao clique, com ou sem texto', async () => {
		const { fetcher, calls } = fakeFetch({ answerCallbackQuery: ok });
		const bot = telegramBot({ token: TOKEN, chatId: '42', fetcher });
		await bot.answerCallback('clique-1', 'Pausado');
		await bot.answerCallback('clique-2');
		expect(calls.map((c) => [c.method, c.body])).toEqual([
			['answerCallbackQuery', { callback_query_id: 'clique-1', text: 'Pausado' }],
			['answerCallbackQuery', { callback_query_id: 'clique-2' }],
		]);
	});

	it('editButtons troca os botões da mensagem no chat do dono', async () => {
		const { fetcher, calls } = fakeFetch({ editMessageReplyMarkup: ok });
		const bot = telegramBot({ token: TOKEN, chatId: '42', fetcher });
		await bot.editButtons(77, [[{ text: 'Retomar', callbackData: 'resume:3' }]]);
		await bot.editButtons(77, []);
		expect(calls.map((c) => c.body)).toEqual([
			{ chat_id: '42', message_id: 77, reply_markup: { inline_keyboard: [[{ text: 'Retomar', callback_data: 'resume:3' }]] } },
			{ chat_id: '42', message_id: 77, reply_markup: { inline_keyboard: [] } },
		]);
	});

	it('editText troca o texto e, sem botões, tira os que havia', async () => {
		const { fetcher, calls } = fakeFetch({ editMessageText: ok });
		const bot = telegramBot({ token: TOKEN, chatId: '42', fetcher });
		await bot.editText(77, { html: '<b>Removido</b>' });
		await bot.editText(77, { html: 'Escolha', buttons: [[{ text: 'Pausar', callbackData: 'pause:3' }]] });
		expect(calls.map((c) => c.body)).toEqual([
			{
				chat_id: '42',
				message_id: 77,
				text: '<b>Removido</b>',
				parse_mode: 'HTML',
				link_preview_options: { is_disabled: true },
				reply_markup: { inline_keyboard: [] },
			},
			{
				chat_id: '42',
				message_id: 77,
				text: 'Escolha',
				parse_mode: 'HTML',
				link_preview_options: { is_disabled: true },
				reply_markup: { inline_keyboard: [[{ text: 'Pausar', callback_data: 'pause:3' }]] },
			},
		]);
	});

	it('editText com previewUrl mostra a foto como prévia de link, grande e acima do texto', async () => {
		const { fetcher, calls } = fakeFetch({ editMessageText: ok });
		await telegramBot({ token: TOKEN, chatId: '42', fetcher }).editText(77, { html: 'Cartão', previewUrl: PHOTO });
		expect(calls[0].body.link_preview_options).toEqual({ url: PHOTO, prefer_large_media: true, show_above_text: true });
	});

	it('editText para o mesmo conteúdo não é erro; outro 400 continua sendo', async () => {
		const same = fakeFetch({
			editMessageText: refused(400, 'Bad Request: message is not modified: specified new message content is the same'),
		});
		await expect(telegramBot({ token: TOKEN, chatId: '42', fetcher: same.fetcher }).editText(77, { html: 'oi' })).resolves.toBeUndefined();
		const gone = fakeFetch({ editMessageText: refused(400, "Bad Request: message can't be edited") });
		await expect(telegramBot({ token: TOKEN, chatId: '42', fetcher: gone.fetcher }).editText(77, { html: 'oi' })).rejects.toThrow(
			TelegramError,
		);
	});

	it('erro do Telegram vira TelegramError com o status', async () => {
		const { fetcher } = fakeFetch({ editMessageReplyMarkup: refused(400, 'Bad Request: message is not modified') });
		const error = await telegramBot({ token: TOKEN, chatId: '42', fetcher })
			.editButtons(77, [])
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(TelegramError);
		expect(error).toMatchObject({ status: 400 });
	});

	it('botFromEnv sem os secrets: toda chamada falha dizendo o que falta', async () => {
		const bot = botFromEnv({ TELEGRAM_CHAT_ID: '42' });
		await expect(bot.send({ html: 'oi' })).rejects.toThrow('TELEGRAM_TOKEN ou TELEGRAM_CHAT_ID não configurado');
		await expect(bot.answerCallback('x')).rejects.toThrow(TelegramError);
		await expect(bot.editButtons(1, [])).rejects.toThrow(TelegramError);
		await expect(bot.editText(1, { html: 'oi' })).rejects.toThrow(TelegramError);
	});
});

describe('mensagem silenciosa', () => {
	it('com `silent`, manda disable_notification no texto e na foto', async () => {
		const { fetcher, calls } = fakeFetch({ sendMessage: ok, sendPhoto: ok });
		const notify = telegramNotifier({ token: TOKEN, chatId: '42', fetcher });
		await notify({ html: 'Resumo', silent: true });
		await notify({ html: 'Resumo', photoUrl: PHOTO, silent: true });
		expect(calls.map((c) => [c.method, c.body.disable_notification])).toEqual([
			['sendMessage', true],
			['sendPhoto', true],
		]);
	});

	it('sem `silent`, não manda o campo', async () => {
		const { fetcher, calls } = fakeFetch({ sendMessage: ok });
		await telegramNotifier({ token: TOKEN, chatId: '42', fetcher })({ html: 'Alerta' });
		expect(calls[0].body).not.toHaveProperty('disable_notification');
	});
});

describe('getWebhookInfo', () => {
	it('lê o webhook e passa a data do erro para milissegundos', async () => {
		const { fetcher, calls } = fakeFetch({
			getWebhookInfo: () =>
				Response.json({
					ok: true,
					result: {
						url: 'https://example.com/hook',
						pending_update_count: 2,
						last_error_date: 1_796_000_000,
						last_error_message: 'Read timeout expired',
					},
				}),
		});
		expect(await getWebhookInfo({ token: TOKEN, chatId: '42', fetcher })).toEqual({
			url: 'https://example.com/hook',
			pendingUpdateCount: 2,
			lastErrorAt: 1_796_000_000_000,
			lastErrorMessage: 'Read timeout expired',
		});
		expect(calls[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/getWebhookInfo`);
	});

	it('sem webhook e sem erro', async () => {
		const { fetcher } = fakeFetch({ getWebhookInfo: () => Response.json({ ok: true, result: { url: '', pending_update_count: 0 } }) });
		expect(await getWebhookInfo({ token: TOKEN, chatId: '42', fetcher })).toEqual({
			url: '',
			pendingUpdateCount: 0,
			lastErrorAt: null,
			lastErrorMessage: null,
		});
	});

	it('sem os secrets, falha dizendo o que falta', async () => {
		await expect(webhookInfoFromEnv({})).rejects.toThrow('TELEGRAM_TOKEN ou TELEGRAM_CHAT_ID não configurado');
	});
});

describe('menu de comandos', () => {
	it('manda a tabela do bot, com o nome do comando sem a barra', async () => {
		const { fetcher, calls } = fakeFetch({ setMyCommands: () => Response.json({ ok: true, result: true }) });
		await setMyCommands({ token: TOKEN, chatId: '42', fetcher }, MENU);
		expect(calls[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/setMyCommands`);
		expect(calls[0].body).toEqual({ commands: MENU });
	});

	it('os comandos seguem as regras do Telegram, que recusaria a lista inteira', () => {
		expect(MENU.length).toBeLessThanOrEqual(100);
		expect(new Set(MENU.map((c) => c.command)).size).toBe(MENU.length);
		for (const { command, description } of MENU) {
			expect(command).toMatch(/^[a-z0-9_]{1,32}$/);
			expect(description.length).toBeGreaterThan(0);
			expect(description.length).toBeLessThanOrEqual(256);
		}
	});

	it('sem os secrets, falha dizendo o que falta', async () => {
		await expect(updateMenuFromEnv({})).rejects.toThrow('TELEGRAM_TOKEN ou TELEGRAM_CHAT_ID não configurado');
	});
});
