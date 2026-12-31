import { describe, expect, it } from 'vitest';
import type { HealthProblem } from '../../src/report/health';
import { healthAlertMessage, weeklySummaryMessage } from '../../src/report/messages';
import { MESSAGE_MAX_LENGTH } from '../../src/telegram/views/common';
import { NOW } from '../db/helpers';
import { DAY, HOUR, product, snapshot, source } from './helpers';

const SINCE = NOW - 7 * DAY;

describe('weeklySummaryMessage', () => {
	it('sem som, com o período, a contagem, as lojas e "tudo em dia"', () => {
		const message = weeklySummaryMessage(
			{ products: [product()], sources: [source()], weekStart: new Map([[1, snapshot()]]), problems: [], since: SINCE },
			NOW,
		);
		expect(message.silent).toBe(true);
		expect(message.html.split('\n')).toEqual([
			'<b>Resumo da semana</b> (23/11 a 30/11)',
			'1 produto monitorado em 1 loja.',
			'',
			'<b>Mudanças</b>',
			'Nenhuma mudança de preço ou estoque.',
			'',
			'<b>Lojas</b>',
			'Loja A: 1 link, última checagem 30/11 às 08:50',
			'',
			'Tudo em dia: nenhuma fonte parada, nenhum alerta preso e o webhook sem erro.',
		]);
	});

	it('mostra a mudança de preço no Pix e de estoque desde o começo da semana', () => {
		const sources = [
			source({ id: 1, pixPriceCents: 17000 }),
			source({ id: 2, productId: 2, available: false }),
			source({ id: 3, productId: 3, pixPriceCents: null, priceCents: 18000 }),
		];
		const weekStart = new Map([
			[1, snapshot({ sourceId: 1 })],
			[2, snapshot({ sourceId: 2 })],
			// No começo da semana tinha Pix, agora não: compara o cartão.
			[3, snapshot({ sourceId: 3, available: false })],
		]);
		const products = [product(), product({ id: 2, name: 'Camiseta' }), product({ id: 3, name: 'Jaqueta' })];
		const { html } = weeklySummaryMessage({ products, sources, weekStart, problems: [], since: SINCE }, NOW);
		expect(html).toContain(
			[
				'<b>Mudanças</b>',
				'#1 Calça (Loja A): Pix de R$ 190,00 para R$ 170,00',
				'#2 Camiseta (Loja A): esgotou',
				'#3 Jaqueta (Loja A): cartão de R$ 200,00 para R$ 180,00; voltou ao estoque',
			].join('\n'),
		);
		expect(html).toContain('3 produtos monitorados em 1 loja.');
	});

	it('tamanho trocado no meio da semana: compara o tamanho de hoje nas duas pontas', () => {
		const sizes = [
			{ label: '42', available: true },
			{ label: '44', available: false },
		];
		const weekStart = new Map([[1, snapshot({ available: true, sizes })]]);
		const now = source({ sizeLabel: '44', available: false });
		const { html } = weeklySummaryMessage({ products: [product()], sources: [now], weekStart, problems: [], since: SINCE }, NOW);
		expect(html).toContain('Nenhuma mudança de preço ou estoque.');
	});

	it('fonte sem registro do começo da semana ou ainda sem checagem ok fica fora das mudanças', () => {
		const sources = [source({ id: 1 }), source({ id: 2, productId: 2, priceCents: null, pixPriceCents: null, available: null })];
		const products = [product(), product({ id: 2, name: 'Camiseta' })];
		const weekStart = new Map([[2, snapshot({ sourceId: 2 })]]);
		const { html } = weeklySummaryMessage({ products, sources, weekStart, problems: [], since: SINCE }, NOW);
		expect(html).toContain('Nenhuma mudança de preço ou estoque.');
	});

	it('produto pausado conta à parte e fica fora das lojas e das mudanças', () => {
		const sources = [source({ id: 1 }), source({ id: 2, productId: 2, pixPriceCents: 1000 })];
		const products = [product(), product({ id: 2, name: 'Camiseta', active: false })];
		const weekStart = new Map([[2, snapshot({ sourceId: 2 })]]);
		const { html } = weeklySummaryMessage({ products, sources, weekStart, problems: [], since: SINCE }, NOW);
		expect(html).toContain('1 produto monitorado em 1 loja, 1 pausado.');
		expect(html).toContain('Loja A: 1 link,');
		expect(html).not.toContain('Camiseta');
	});

	it('loja fechada e fontes com falha aparecem na linha da loja', () => {
		const closed = {
			id: 2,
			name: 'Loja B',
			domain: 'b.example',
			status: 'closed' as const,
			statusSince: NOW - 2 * DAY,
			nextCheckAt: null,
			blockStreak: 0,
			blockedUntil: null,
			lastReadAt: null,
			lastCheckedAt: null,
			homeCheckedAt: null,
			errorStreak: 0,
		};
		const sources = [
			source({ id: 1, failCount: 2, lastOutcome: 'blocked' }),
			source({ id: 2, failCount: 1, lastOutcome: 'network_error' }),
			source({ id: 3, storeId: 2, store: closed }),
		];
		const { html } = weeklySummaryMessage({ products: [product()], sources, weekStart: new Map(), problems: [], since: SINCE }, NOW);
		expect(html).toContain('Loja A: 2 links, última checagem 30/11 às 08:50, 2 com falha (robô bloqueado, erro de rede)');
		expect(html).toContain('Loja B: 1 link, fechada desde 28/11 às 09:00, última checagem 30/11 às 08:50');
		expect(html).not.toContain('Tudo em dia');
		expect(html.split('\n').at(-1)).toBe(
			'O robô está em dia: nenhum alerta preso e o webhook sem erro. Lojas que pedem atenção: Loja A, Loja B.',
		);
	});

	it('loja fechada sem nenhum problema do robô: não diz "tudo em dia" e continua sem som', () => {
		const { store } = source();
		const closed = source({ id: 2, storeId: 2, store: { ...store, id: 2, name: 'Loja B', status: 'closed', statusSince: NOW - DAY } });
		const { html, silent } = weeklySummaryMessage(
			{ products: [product()], sources: [source(), closed], weekStart: new Map(), problems: [], since: SINCE },
			NOW,
		);
		expect(html.split('\n').at(-1)).toBe('O robô está em dia: nenhum alerta preso e o webhook sem erro. Loja que pede atenção: Loja B.');
		expect(silent).toBe(true);
	});

	it('loja bloqueando o robô mostra até quando', () => {
		const blocked = {
			id: 1,
			name: 'Loja A',
			domain: 'a.example',
			status: 'open' as const,
			statusSince: NOW,
			nextCheckAt: null,
			blockStreak: 3,
			blockedUntil: NOW + 2 * HOUR,
			lastReadAt: null,
			lastCheckedAt: null,
			homeCheckedAt: null,
			errorStreak: 0,
		};
		const sources = [source({ lastOutcome: 'blocked', store: blocked })];
		const { html } = weeklySummaryMessage({ products: [product()], sources, weekStart: new Map(), problems: [], since: SINCE }, NOW);
		expect(html).toContain('Loja A: 1 link, bloqueando o robô até 30/11 às 11:00, última checagem 30/11 às 08:50');
		expect(html).toContain('Loja que pede atenção: Loja A.');
	});

	it('espera da loja já vencida não aparece', () => {
		const { store } = source();
		const sources = [source({ store: { ...store, blockStreak: 1, blockedUntil: NOW } })];
		const { html } = weeklySummaryMessage({ products: [product()], sources, weekStart: new Map(), problems: [], since: SINCE }, NOW);
		expect(html).toContain('Loja A: 1 link, última checagem 30/11 às 08:50');
		expect(html).toContain('Tudo em dia');
	});

	it('com problemas, sai com som e lista eles no fim', () => {
		const problems: HealthProblem[] = [{ kind: 'webhook_missing' }];
		const { html, silent } = weeklySummaryMessage(
			{ products: [product()], sources: [source()], weekStart: new Map(), problems, since: SINCE },
			NOW,
		);
		expect(silent).toBeUndefined();
		expect(html.split('\n').slice(-2)).toEqual([
			'<b>Problemas</b>',
			'O webhook do Telegram não está configurado: os comandos do bot não chegam.',
		]);
	});

	it('escapa o nome do produto e da loja', () => {
		const sources = [
			source({
				store: {
					id: 1,
					name: 'A & B',
					domain: 'ab.example',
					status: 'open',
					statusSince: NOW,
					nextCheckAt: null,
					blockStreak: 0,
					blockedUntil: null,
					lastReadAt: null,
					lastCheckedAt: null,
					homeCheckedAt: null,
					errorStreak: 0,
				},
			}),
		];
		const { html } = weeklySummaryMessage({ products: [product()], sources, weekStart: new Map(), problems: [], since: SINCE }, NOW);
		expect(html).toContain('A &amp; B: 1 link');
	});

	it('o primeiro resumo do mês lembra do backup, e os outros não', () => {
		const summary = (now: number) =>
			weeklySummaryMessage({ products: [product()], sources: [source()], weekStart: new Map(), problems: [], since: now - 7 * DAY }, now);
		const reminder = 'Backup do mês: rode <code>npm run db:backup</code> na pasta do projeto.';
		// 07/12 é a primeira segunda de dezembro; 14/12, a segunda.
		const first = summary(NOW + 7 * DAY);
		expect(first.html.split('\n').at(-1)).toBe(reminder);
		expect(first.silent).toBe(true);
		expect(summary(NOW + 14 * DAY).html).not.toContain(reminder);
	});

	it('mensagem grande demais é cortada para caber', () => {
		const products = Array.from({ length: 200 }, (_, i) => product({ id: i + 1, name: `Peça com um nome bem comprido ${i}` }));
		const sources = products.map((p) => source({ id: p.id, productId: p.id, pixPriceCents: 10000 }));
		const weekStart = new Map(sources.map((s) => [s.id, snapshot({ sourceId: s.id })]));
		const { html } = weeklySummaryMessage({ products, sources, weekStart, problems: [], since: SINCE }, NOW);
		expect(html.length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
		expect(html.endsWith('(mensagem cortada)')).toBe(true);
	});
});

describe('healthAlertMessage', () => {
	it('com som, uma linha por problema', () => {
		const message = healthAlertMessage([
			{ kind: 'stale', product: { id: 3, name: 'Calça <teste>' }, storeName: 'Loja A', lastCheckedAt: NOW - 20 * HOUR },
			{ kind: 'stale', product: { id: 4, name: 'Jaqueta' }, storeName: 'Loja B', lastCheckedAt: null },
			{ kind: 'undelivered', product: { id: 5, name: 'Camisa' }, storeName: 'Loja C', attempts: 7 },
			{ kind: 'webhook_error', message: 'Wrong response from the webhook: 500', at: NOW - 2 * HOUR, pendingUpdateCount: 2 },
			{ kind: 'webhook_unknown', error: 'falha de rede ao falar com o Telegram' },
			{ kind: 'store_unread', storeName: 'Loja D', lastReadAt: NOW - 30 * HOUR, blocked: true, closed: false },
			{ kind: 'store_unread', storeName: 'Loja E', lastReadAt: NOW - 26 * HOUR, blocked: false, closed: false },
			{ kind: 'store_unread', storeName: 'Loja F', lastReadAt: NOW - 26 * HOUR, blocked: true, closed: true },
			{ kind: 'closure_unconfirmed', product: { id: 6, name: 'Bermuda' }, storeName: 'Loja G' },
			{ kind: 'store_overdue', storeName: 'Loja H', dueAt: NOW - 3 * HOUR },
			{
				kind: 'alert_waiting',
				product: { id: 7, name: 'Boné' },
				storeName: 'Loja I',
				alert: { types: ['restock', 'low_stock'], since: NOW - 3 * HOUR },
				reason: 'closed',
			},
			{
				kind: 'alert_waiting',
				product: { id: 7, name: 'Boné' },
				storeName: 'Loja I',
				alert: { types: ['price_drop'], since: NOW },
				reason: 'blocked',
			},
			{
				kind: 'alert_waiting',
				product: { id: 7, name: 'Boné' },
				storeName: 'Loja I',
				alert: { types: ['price_drop'], since: NOW },
				reason: 'failing',
			},
			{
				kind: 'alert_lost',
				product: { id: 8, name: 'Meia' },
				storeName: 'Loja J',
				sourceId: 9,
				alert: { types: ['restock'], since: NOW - HOUR },
			},
			{ kind: 'source_error', product: { id: 9, name: 'Cinto' }, storeName: 'Loja K', failCount: 4 },
			{ kind: 'store_error', storeName: 'Loja L', errorStreak: 5 },
			{
				kind: 'still_failing',
				storeName: 'Loja M & N',
				products: [
					{ id: 10, name: 'Gorro' },
					{ id: 11, name: 'Luva' },
				],
				since: NOW - 26 * HOUR,
				outcomes: ['module_broken', 'network_error'],
			},
			{
				kind: 'still_failing',
				storeName: 'Loja O',
				products: [{ id: 12, name: 'Sapato' }],
				since: NOW - 26 * HOUR,
				outcomes: ['module_broken'],
			},
			{ kind: 'still_failing', storeName: 'Loja P', products: [{ id: 13, name: 'Bolsa' }], since: null, outcomes: ['unknown_page'] },
		]);
		expect(message.silent).toBeUndefined();
		expect(message.html.split('\n')).toEqual([
			'<b>Robô com problema</b>',
			'#3 Calça &lt;teste&gt; (Loja A): sem checagem desde 29/11 às 13:00',
			'#4 Jaqueta (Loja B): nunca foi checado',
			'#5 Camisa (Loja C): o alerta não saiu em 7 checagens seguidas; o motivo está no log.',
			'O Telegram não conseguiu entregar ao webhook em 30/11 às 07:00: Wrong response from the webhook: 500. 2 mensagens esperando.',
			'Não consegui consultar o webhook do Telegram: falha de rede ao falar com o Telegram',
			'Loja D: sem leitura da loja desde 29/11 às 03:00, bloqueando o robô. Confira as peças dela na loja.',
			'Loja E: sem leitura da loja desde 29/11 às 07:00. Confira as peças dela na loja.',
			'Loja F: sem leitura da loja desde 29/11 às 07:00, bloqueando o robô. Para o robô, ela segue fechada; confira se já reabriu.',
			'#6 Bermuda (Loja G): o link redireciona, e não consegui confirmar pela página inicial se a loja fechou. Confira na loja.',
			'Loja H: fechada, com a visita à página inicial atrasada desde 30/11 às 06:00. Confira se já reabriu.',
			'#7 Boné (Loja I): o aviso de 30/11 às 06:00 (reposição, estoque baixo) não saiu, e a loja está fechada. O robô tenta de novo na próxima leitura da peça.',
			'#7 Boné (Loja I): o aviso de 30/11 às 09:00 (queda de preço) não saiu, e a loja está bloqueando o robô. O robô tenta de novo na próxima leitura da peça.',
			'#7 Boné (Loja I): o aviso de 30/11 às 09:00 (queda de preço) não saiu, e a última checagem da peça falhou. O robô tenta de novo na próxima leitura da peça.',
			'#8 Meia (Loja J): o aviso de 30/11 às 08:00 (reposição) não saiu a tempo, e o motivo dele já passou. Confira a peça na loja.',
			'#9 Cinto (Loja K): 4 falhas seguidas, a última por erro do robô. O motivo está no log.',
			'Loja L: o robô deu erro nas últimas 5 visitas à página inicial. O motivo está no log.',
			'Loja M &amp; N: 2 peças com falha desde 29/11 às 07:00 (o módulo não conseguiu ler a página, erro de rede).',
			'#12 Sapato (Loja O): com falha desde 29/11 às 07:00 (o módulo não conseguiu ler a página).',
			'#13 Bolsa (Loja P): com falha (página desconhecida), e o aviso disso não saiu.',
			'',
			'A conferência roda de novo amanhã.',
		]);
	});
});
