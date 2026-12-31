/**
 * Contrato dos módulos de loja. Cada loja (ou plataforma) tem um módulo que
 * sabe reconhecer a página de produto e extrair preço e estoque dela.
 */

/** Uma página buscada por fetchPage. Com `dataUrl` no módulo, o `html` é o corpo do endereço de dados (JSON, na Shopify). */
export interface FetchedPage {
	requestedUrl: string;
	/** URL depois dos redirecionamentos. */
	finalUrl: string;
	status: number;
	headers: Headers;
	html: string;
}

export interface SizeState {
	/** Rótulo como a loja mostra: "42", "M". */
	label: string;
	available: boolean;
	/** Quantidade exata, quando a loja expõe. */
	stock?: number;
	/** Id deste tamanho nesta peça. Um id que a loja repete em outras peças não serve: é por ele que se reconhece a peça. */
	variantId?: string;
	/**
	 * Preços deste tamanho, quando a loja cobra diferente por tamanho. Com
	 * `priceCents`, os três valem no lugar dos do produto para quem monitora o tamanho.
	 */
	priceCents?: number;
	pixPriceCents?: number;
	listPriceCents?: number;
}

export interface ProductSnapshot {
	title: string;
	/** Preço de vitrine (cartão), em centavos. */
	priceCents: number;
	pixPriceCents?: number;
	/** Preço "De:", quando há promoção. */
	listPriceCents?: number;
	sizes: SizeState[];
	/** Foto principal. A URL fica na fonte, para os alertas e o cartão. */
	imageUrl?: string;
}

export interface StoreAdapter {
	id: string;
	/** Marcadores do módulo: dá para afirmar que é a página de um produto. */
	isProductPage(html: string): boolean;
	/**
	 * O que identifica a peça dentro da loja, tirado do link. Dois links da mesma
	 * peça (com `?variant=`, dentro de uma coleção) dão a mesma chave.
	 */
	productKey(productUrl: string): string;
	/** Extrai o snapshot do corpo buscado (HTML, ou o JSON do `dataUrl`). Lança ParseError dizendo qual dado faltou. */
	parse(html: string): ProductSnapshot;
	/**
	 * Endereço que a checagem busca no lugar do link da peça (opcional), quando
	 * a loja expõe os dados num formato menor que a página. O link da peça
	 * continua sendo o que vai para o banco e para o botão "Abrir na loja".
	 */
	dataUrl?(productUrl: string): string;
	/**
	 * Reconhece a plataforma pela página de produto (opcional). Usado só na
	 * prévia do /add de uma loja nova; depois, ela fica gravada com o módulo.
	 */
	detect?(html: string): boolean;
	/**
	 * Moeda dos preços, lida no HTML da peça (opcional), para a plataforma que
	 * mostra o preço na moeda do visitante. null se a página não diz.
	 */
	priceCurrency?(html: string): string | null;
	/** Detecção própria de loja fechada (opcional). */
	detectClosed?(page: FetchedPage): boolean;
	/**
	 * Onde a mesma foto pode estar num formato que o Telegram mostra (opcional), na
	 * ordem em que o robô procura. Lista vazia se a foto da página já serve.
	 */
	photoAlternatives?(imageUrl: string): string[];
	/** Intervalo com o meu tamanho esgotado, se for diferente do padrão (SOLD_OUT_INTERVAL_MS). */
	soldOutIntervalMs?: number;
	/** Intervalo com o meu tamanho disponível, se for diferente do padrão (CHECK_INTERVAL_MS). */
	checkIntervalMs?: number;
	/** Primeira espera depois de a loja bloquear o robô, se for diferente do padrão (CHECK_INTERVAL_MS). */
	blockWaitMs?: number;
}

/** O HTML é de um produto, mas falta ou está estranho algum dado. */
export class ParseError extends Error {
	constructor(
		readonly field: string,
		detail: string,
	) {
		super(`${field}: ${detail}`);
		this.name = 'ParseError';
	}
}
