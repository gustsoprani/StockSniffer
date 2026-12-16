import { describe, expect, it } from 'vitest';
import { parseCallbackData } from '../../src/telegram/callbacks';
import { parseCommand, parseUpdate } from '../../src/telegram/update';

describe('parseUpdate', () => {
	it('mensagem de texto', () => {
		const update = {
			update_id: 10,
			message: { message_id: 5, date: 0, chat: { id: 123456789, type: 'private' }, from: { id: 123456789 }, text: '/lista' },
		};
		expect(parseUpdate(update)).toEqual({ kind: 'message', updateId: 10, chatId: '123456789', messageId: 5, text: '/lista' });
	});

	it('mensagem sem texto (foto, figurinha) vem com texto vazio', () => {
		const update = { update_id: 10, message: { message_id: 5, chat: { id: 1 }, photo: [] } };
		expect(parseUpdate(update)).toEqual({ kind: 'message', updateId: 10, chatId: '1', messageId: 5, text: '' });
	});

	it('clique num botão, com os botões da mensagem', () => {
		const update = {
			update_id: 11,
			callback_query: {
				id: '4382bfdwdsb323b2d9',
				from: { id: 1 },
				data: 'pause:3',
				message: {
					message_id: 77,
					chat: { id: 1 },
					reply_markup: {
						inline_keyboard: [
							[
								{ text: 'Abrir na loja', url: 'https://loja.example/p' },
								{ text: 'Pausar', callback_data: 'pause:3' },
								{ text: 'Outro tipo', switch_inline_query: '' },
							],
						],
					},
				},
			},
		};
		expect(parseUpdate(update)).toEqual({
			kind: 'callback',
			updateId: 11,
			chatId: '1',
			messageId: 77,
			callbackId: '4382bfdwdsb323b2d9',
			data: 'pause:3',
			buttons: [
				[
					{ text: 'Abrir na loja', url: 'https://loja.example/p' },
					{ text: 'Pausar', callbackData: 'pause:3' },
				],
			],
		});
	});

	it('ignora o que o bot não trata', () => {
		expect(parseUpdate(null)).toBeNull();
		expect(parseUpdate('texto')).toBeNull();
		expect(parseUpdate([])).toBeNull();
		expect(parseUpdate({ update_id: 1, edited_message: { message_id: 1, chat: { id: 1 } } })).toBeNull();
		expect(parseUpdate({ message: { message_id: 1, chat: { id: 1 }, text: '/lista' } })).toBeNull();
		expect(parseUpdate({ update_id: 1, message: { chat: { id: 1 } } })).toBeNull();
		expect(parseUpdate({ update_id: 1, message: { message_id: 1, chat: {} } })).toBeNull();
		// Clique sem a mensagem: não dá para saber o chat.
		expect(parseUpdate({ update_id: 1, callback_query: { id: 'x', data: 'cancel', from: { id: 1 } } })).toBeNull();
	});
});

describe('parseCommand', () => {
	it.each([
		['/lista', { name: 'lista', args: [] }],
		['  /status 3  ', { name: 'status', args: ['3'] }],
		['/alvo 3 R$  189,90', { name: 'alvo', args: ['3', 'R$', '189,90'] }],
		['/Histórico 2', { name: 'historico', args: ['2'] }],
		['/LISTA@stock_sniffer_bot', { name: 'lista', args: [] }],
	])('%j', (text, expected) => {
		expect(parseCommand(text)).toEqual(expected);
	});

	it.each(['lista', '', '/ lista', '/123', 'oi /lista'])('%j não é comando', (text) => {
		expect(parseCommand(text)).toBeNull();
	});
});

describe('parseCallbackData', () => {
	it('ações dos botões do bot', () => {
		expect(parseCallbackData('pause:12')).toEqual({ action: 'pause', productId: 12 });
		expect(parseCallbackData('resume:1')).toEqual({ action: 'resume', productId: 1 });
		expect(parseCallbackData('remove:7')).toEqual({ action: 'remove', productId: 7 });
		expect(parseCallbackData('cancel')).toEqual({ action: 'cancel' });
		expect(parseCallbackData('cancel:7')).toEqual({ action: 'cancel', productId: 7 });
		expect(parseCallbackData('cmd:status:3')).toEqual({ action: 'command', command: 'status', productId: 3 });
		expect(parseCallbackData('cmd:alvo:3')).toEqual({ action: 'command', command: 'alvo', productId: 3 });
		expect(parseCallbackData('add:0a1b2c3d:0')).toEqual({ action: 'add', token: '0a1b2c3d', choice: 0 });
		expect(parseCallbackData('add:0a1b2c3d:12')).toEqual({ action: 'add', token: '0a1b2c3d', choice: 12 });
		expect(parseCallbackData('add:0a1b2c3d:skip')).toEqual({ action: 'add', token: '0a1b2c3d', choice: 'skip' });
		expect(parseCallbackData('add:0a1b2c3d:cancel')).toEqual({ action: 'add', token: '0a1b2c3d', choice: 'cancel' });
		expect(parseCallbackData('size:4:GG')).toEqual({ action: 'size', sourceId: 4, label: 'GG' });
		expect(parseCallbackData('size:4:P / PRETA:OFF')).toEqual({ action: 'size', sourceId: 4, label: 'P / PRETA:OFF' });
		expect(parseCallbackData('keep:4')).toEqual({ action: 'keep', sourceId: 4 });
		expect(parseCallbackData('ls:0')).toEqual({ action: 'panel_list', page: 0 });
		expect(parseCallbackData('ls:12')).toEqual({ action: 'panel_list', page: 12 });
		expect(parseCallbackData('pv:3:1')).toEqual({ action: 'panel', view: 'card', productId: 3, page: 1 });
		expect(parseCallbackData('pk:3:0')).toEqual({ action: 'panel', view: 'check', productId: 3, page: 0 });
		expect(parseCallbackData('ph:3:0')).toEqual({ action: 'panel', view: 'history', productId: 3, page: 0 });
		expect(parseCallbackData('pp:3:0')).toEqual({ action: 'panel', view: 'toggle', productId: 3, page: 0 });
		expect(parseCallbackData('pr:3:0')).toEqual({ action: 'panel', view: 'remove', productId: 3, page: 0 });
		expect(parseCallbackData('px:3:0')).toEqual({ action: 'panel', view: 'confirm_remove', productId: 3, page: 0 });
	});

	it.each([
		'',
		'pause',
		'pause:',
		'pause:abc',
		'comprar:1',
		'pause:1:2',
		'cmd:lista:1',
		'cmd:status:',
		'cmd:constructor:1',
		'add:0a1b2c3d',
		'add:0a1b2c3d:',
		'add:curto:0',
		'add:0A1B2C3D:0',
		'add:0a1b2c3d:-1',
		'add:0a1b2c3d:1234',
		'add:0a1b2c3d:pular',
		'size:4',
		'size:4:',
		'size:x:G',
		'keep:',
		'keep:4:G',
		'ls:',
		'ls:x',
		'ls:12345',
		'pv:3',
		'pv:3:',
		'pz:3:0',
		'pv:x:0',
	])('%j não é de nenhum botão', (data) => {
		expect(parseCallbackData(data)).toBeNull();
	});
});
