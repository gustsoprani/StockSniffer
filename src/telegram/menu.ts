/**
 * Os comandos do bot, na ordem em que aparecem no /ajuda e no menu que o
 * Telegram abre com a "/". Uma tabela só, para um não ficar atrás do outro.
 */
export interface MenuCommand {
	/** Sem a barra. O Telegram só aceita minúsculas sem acento, números e "_". */
	command: string;
	description: string;
}

export const MENU: readonly MenuCommand[] = [
	{ command: 'add', description: 'cadastra uma peça pelo link da loja (ou só cole o link)' },
	{ command: 'lista', description: 'painel dos produtos; toque num deles para ver o cartão' },
	{ command: 'status', description: 'detalhes de um produto, com foto' },
	{ command: 'historico', description: 'últimos registros de preço e estoque' },
	{ command: 'checar', description: 'checa agora' },
	{ command: 'alvo', description: 'define o preço-alvo (off tira)' },
	{ command: 'tamanhos', description: 'troca os tamanhos vigiados' },
	{ command: 'pausar', description: 'para de checar um produto' },
	{ command: 'retomar', description: 'volta a checar um produto pausado' },
	{ command: 'remover', description: 'apaga o produto e o histórico' },
	{ command: 'cancelar', description: 'desiste de uma pergunta do bot' },
	{ command: 'ajuda', description: 'mostra os comandos' },
];
