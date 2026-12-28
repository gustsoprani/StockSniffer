import { describe, expect, it } from 'vitest';
import {
	escapeHtml,
	sourceAlertMessage,
	sourceFailingMessage,
	storeBlockedMessage,
	storeClosedMessage,
	storeReopenedMessage,
} from '../../src/alerts/messages';
import type { SourceState } from '../../src/db/types';
import { NOW } from '../db/helpers';

const DAY = 24 * 60 * 60 * 1000;

const CTX = {
	product: { id: 7, name: 'Calça <teste> & cia' },
	store: { name: 'Loja Exemplo' },
	source: { id: 3, url: 'https://loja.example/p/calca', sizeLabel: '42' },
};

const STATE: SourceState = { priceCents: 17600, pixPriceCents: 16720, listPriceCents: 23530, available: true, stock: 1 };

const BUTTONS = [
	[
		{ text: 'Abrir na loja', url: 'https://loja.example/p/calca' },
		{ text: 'Pausar', callbackData: 'pause:7' },
	],
];

describe('escapeHtml', () => {
	it('escapa o que o HTML do Telegram exige, e as aspas', () => {
		expect(escapeHtml('a < b & c > "d"')).toBe('a &lt; b &amp; c &gt; &quot;d&quot;');
	});
});

describe('sourceAlertMessage', () => {
	it('junta os gatilhos numa mensagem, com os preços, o estoque e os botões', () => {
		const message = sourceAlertMessage(CTX, STATE, [{ type: 'restock' }, { type: 'low_stock', stock: 1 }]);
		expect(message.html).toBe(
			[
				'<b>Calça &lt;teste&gt; &amp; cia</b>',
				'Voltou ao estoque',
				'Última unidade',
				'',
				'Loja Exemplo · tamanho 42',
				'Pix: R$ 167,20',
				'Cartão: R$ 176,00',
				'De: R$ 235,30',
				'Estoque: 1 unidade',
			].join('\n'),
		);
		expect(message.buttons).toEqual(BUTTONS);
		expect(message).not.toHaveProperty('photoUrl');
	});

	it('com a foto da página, a mensagem leva photoUrl', () => {
		const message = sourceAlertMessage(CTX, STATE, [{ type: 'restock' }], 'https://cdn.example/calca.jpg');
		expect(message.photoUrl).toBe('https://cdn.example/calca.jpg');
	});

	it('preço-alvo e queda com promoção, com o destaque do menor preço', () => {
		const { html } = sourceAlertMessage(CTX, { ...STATE, stock: 5 }, [
			{ type: 'target_price', targetCents: 25000, price: { kind: 'pix', cents: 16720 } },
			{
				type: 'price_drop',
				kind: 'pix',
				fromCents: 19000,
				toCents: 16720,
				lowestEver: true,
				promo: { listPriceCents: 23530, priceCents: 17600 },
			},
		]);
		expect(html.split('\n').slice(1, 4)).toEqual([
			'Chegou no preço-alvo de R$ 250,00',
			'O preço no Pix caiu 12% em relação à referência: de R$ 190,00 para R$ 167,20, o menor desde o início do monitoramento',
			'Em promoção: de R$ 235,30 por R$ 176,00 no cartão',
		]);
		expect(html).toContain('Estoque: 5 unidades');
	});

	it('sem Pix, sem "De" e sem estoque, essas linhas somem', () => {
		const { html } = sourceAlertMessage(
			CTX,
			{ priceCents: 27000, pixPriceCents: null, listPriceCents: null, available: true, stock: null },
			[{ type: 'price_drop', kind: 'card', fromCents: 30000, toCents: 27000, lowestEver: false }],
		);
		expect(html.split('\n')).toEqual([
			'<b>Calça &lt;teste&gt; &amp; cia</b>',
			'O preço caiu 10% em relação à referência: de R$ 300,00 para R$ 270,00',
			'',
			'Loja Exemplo · tamanho 42',
			'Cartão: R$ 270,00',
		]);
	});
});

describe('sourceFailingMessage', () => {
	it('página desconhecida traz status, título e URL final', () => {
		const message = sourceFailingMessage(CTX, {
			outcome: 'unknown_page',
			error: { message: 'página sem marcadores de produto', status: 200, finalUrl: 'https://loja.example/x', title: 'Nova' },
			failCount: 3,
		});
		expect(message.html).toBe(
			[
				'<b>Fonte com problema: Calça &lt;teste&gt; &amp; cia</b>',
				'Loja Exemplo · tamanho 42',
				'3 falhas seguidas. A página não parece de produto: HTTP 200, título &quot;Nova&quot;, URL final https://loja.example/x.',
			].join('\n'),
		);
		expect(message.buttons).toEqual(BUTTONS);
	});

	it.each([
		['module_broken', 'O módulo da loja não conseguiu ler a página (preço: ausente).'],
		['product_removed', 'O produto saiu do ar (HTTP 404). A fonte continua sendo checada'],
		['network_error', 'Erro de rede (sem resposta em 15000 ms).'],
		[
			'suspect',
			'A leitura da página não bateu com a anterior: nenhum tamanho em comum (antes: 40; agora: P). Enquanto isso, não sai alerta de preço nem de estoque; se a leitura nova se repetir, ela passa a valer como base.',
		],
	] as const)('%s', (outcome, text) => {
		const messages = {
			module_broken: 'preço: ausente',
			product_removed: 'HTTP 404',
			network_error: 'sem resposta em 15000 ms',
			suspect: 'nenhum tamanho em comum (antes: 40; agora: P)',
		};
		const { html } = sourceFailingMessage(CTX, { outcome, error: { message: messages[outcome] }, failCount: 4 });
		expect(html).toContain(`4 falhas seguidas. ${text}`);
	});
});

describe('mensagens de loja', () => {
	const store = { name: 'Loja Exemplo', domain: 'loja.example' };

	it('loja fechou: desde quando, no horário de Brasília, e a página de bloqueio', () => {
		const message = storeClosedMessage(store, { closedUrl: 'https://loja.example/password', since: Date.UTC(2026, 11, 8, 21, 39) });
		expect(message.html).toBe(
			['<b>Loja fechou: Loja Exemplo</b>', 'Fechada desde 08/12 às 18:39.', 'Página de bloqueio: https://loja.example/password'].join('\n'),
		);
		expect(message.buttons).toEqual([[{ text: 'Abrir na loja', url: 'https://loja.example/' }]]);
	});

	it('loja bloqueando o robô: quantas tentativas, até quando e quantos links esperam', () => {
		const until = Date.UTC(2026, 11, 9, 3, 15);
		const message = storeBlockedMessage(store, { streak: 6, until, error: { message: 'HTTP 429' }, waiting: 3 });
		expect(message.html).toBe(
			[
				'<b>Loja bloqueando o robô: Loja Exemplo</b>',
				'6 tentativas seguidas bloqueadas (HTTP 429). O robô tenta de novo em 09/12 às 00:15; até lá, os 3 links dessa loja ficam sem checagem.',
			].join('\n'),
		);
		expect(message.buttons).toEqual([[{ text: 'Abrir na loja', url: 'https://loja.example/' }]]);
		const single = storeBlockedMessage(store, { streak: 7, until, error: { message: 'HTTP 403' }, waiting: 1 });
		expect(single.html).toContain('até lá, o link dessa loja fica sem checagem.');
	});

	it('loja bloqueando o robô: com a última leitura conhecida, diz quando foi', () => {
		const until = Date.UTC(2026, 11, 9, 3, 15);
		const lastReadAt = Date.UTC(2026, 11, 8, 22, 39);
		const message = storeBlockedMessage(store, { streak: 6, until, error: { message: 'HTTP 429' }, waiting: 2, lastReadAt });
		expect(message.html.split('\n').at(-1)).toBe('Última leitura da loja: 08/12 às 19:39.');
		const unknown = storeBlockedMessage(store, { streak: 6, until, error: { message: 'HTTP 429' }, waiting: 2, lastReadAt: null });
		expect(unknown.html).not.toContain('Última leitura');
	});

	it('loja bloqueando o robô com ela fechada: diz desde quando e pede para conferir a reabertura', () => {
		const until = Date.UTC(2026, 11, 9, 3, 15);
		const block = { streak: 6, until, error: { message: 'HTTP 429' }, waiting: 2 };
		const message = storeBlockedMessage(store, { ...block, closedSince: Date.UTC(2026, 11, 8, 21, 39) });
		expect(message.html.split('\n').at(-1)).toBe('Para o robô, ela está fechada desde 08/12 às 18:39. Confira na loja se já reabriu.');
		expect(storeBlockedMessage(store, { ...block, closedSince: null }).html).not.toContain('fechada');
	});

	it('loja reabriu: quanto tempo ficou fechada', () => {
		const { html } = storeReopenedMessage(store, 200 * 60 * 1000);
		expect(html).toBe(
			['<b>Loja reabriu: Loja Exemplo</b>', 'Ficou fechada por 3 h 20 min. As fontes ativas dela entram na fila agora.'].join('\n'),
		);
	});
});

describe('sourceAlertMessage com vários tamanhos', () => {
	it('o cabeçalho lista os tamanhos e o alerta mostra cada um com o seu estoque, sem a soma', () => {
		const ctx = { ...CTX, source: { ...CTX.source, sizeLabel: 'GG|XG' } };
		const sizes = [
			{ label: 'GG', available: false, stock: null },
			{ label: 'XG', available: true, stock: 2 },
		];
		const { html } = sourceAlertMessage(ctx, { ...STATE, stock: 2, availableSizes: ['XG'], sizes }, [{ type: 'restock' }]);
		expect(html).toContain('Loja Exemplo · tamanhos GG, XG');
		expect(html).toContain('Tamanhos: GG esgotado · XG 2 unidades');
		expect(html).not.toContain('Estoque:');
		expect(sourceAlertMessage(ctx, STATE, [{ type: 'restock', sizes: ['XG'] }]).html).toContain('Voltou ao estoque: XG');
	});
});

describe('sourceAlertMessage: tamanho sumido', () => {
	const soldOut: SourceState = { priceCents: 17600, pixPriceCents: 16720, listPriceCents: null, available: false, stock: null };

	it('explica o que aconteceu e traz os tamanhos da página, quatro por linha, e o Manter', () => {
		const message = sourceAlertMessage(CTX, soldOut, [
			{ type: 'size_missing', labels: ['42'], since: NOW - 2 * DAY, onPage: ['P', 'M', 'G', 'GG', 'XG'] },
		]);
		expect(message.html.split('\n').slice(0, 2)).toEqual([
			'<b>Calça &lt;teste&gt; &amp; cia</b>',
			'O tamanho 42 sumiu da página em 28/11 às 09:00 e, desde então, conta como esgotado. Se a loja trocou o nome, toque no tamanho novo; para seguir com o 42, toque em Manter.',
		]);
		expect(message.buttons).toEqual([
			...BUTTONS,
			[
				{ text: 'P', callbackData: 'size:3:P' },
				{ text: 'M', callbackData: 'size:3:M' },
				{ text: 'G', callbackData: 'size:3:G' },
				{ text: 'GG', callbackData: 'size:3:GG' },
			],
			[{ text: 'XG', callbackData: 'size:3:XG' }],
			[{ text: 'Manter', callbackData: 'keep:3' }],
		]);
	});

	it('vários tamanhos sumidos, e página sem outro tamanho: só o Manter', () => {
		const ctx = { ...CTX, source: { ...CTX.source, sizeLabel: '42|44' } };
		const message = sourceAlertMessage(ctx, soldOut, [{ type: 'size_missing', labels: ['42', '44'], since: NOW - 3 * DAY, onPage: [] }]);
		expect(message.html).toContain(
			'Os tamanhos 42, 44 sumiram da página em 27/11 às 09:00 e, desde então, contam como esgotados. A página não mostra outro tamanho; para seguir com eles, toque em Manter.',
		);
		expect(message.buttons).toEqual([...BUTTONS, [{ text: 'Manter', callbackData: 'keep:3' }]]);
	});

	it('rótulo que não cabe nos 64 bytes do botão fica de fora', () => {
		const long = 'TAMANHO ÚNICO COM UM NOME COMPRIDO DEMAIS PARA CABER NO BOTÃO';
		const message = sourceAlertMessage(CTX, soldOut, [{ type: 'size_missing', labels: ['42'], since: NOW, onPage: ['P', long] }]);
		expect(message.buttons?.slice(1)).toEqual([[{ text: 'P', callbackData: 'size:3:P' }], [{ text: 'Manter', callbackData: 'keep:3' }]]);
	});
});

describe('sourceAlertMessage: leitura nova como base', () => {
	const STATE: SourceState = { priceCents: 17600, pixPriceCents: 16720, listPriceCents: null, available: true, stock: 4 };

	it('nenhum tamanho em comum: diz o que não bateu e que o módulo pode estar errado', () => {
		const { html } = sourceAlertMessage(CTX, { ...STATE, available: false, stock: null }, [
			{ type: 'new_baseline', kind: 'other_grid', reason: 'nenhum tamanho em comum (antes: 40, 42; agora: P, M)' },
		]);
		expect(html.split('\n')[1]).toBe(
			'Em 3 checagens seguidas, a leitura da página não bateu com a anterior: nenhum tamanho em comum (antes: 40, 42; agora: P, M). A leitura nova passou a valer como base, e o preço não foi comparado com o de antes. Se a loja não trocou a grade, o módulo pode estar lendo a página errado.',
		);
	});

	it('ids novos numa reposição: abre com "Voltou ao estoque", e a explicação vem depois', () => {
		const { html } = sourceAlertMessage(CTX, STATE, [
			{ type: 'restock' },
			{ type: 'new_baseline', kind: 'new_ids', reason: 'os mesmos tamanhos com outros ids na loja (P, M)' },
		]);
		expect(html.split('\n').slice(1, 3)).toEqual([
			'Voltou ao estoque',
			'Os tamanhos da página têm os mesmos nomes, mas outros ids na loja. Deve ser a loja recadastrando a peça; confira no link se ainda é a mesma. O preço não foi comparado com o de antes.',
		]);
	});
});
