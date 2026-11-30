import { handleRequest } from './http/router';

export default {
	fetch(request, env) {
		return handleRequest(request, env);
	},
} satisfies ExportedHandler<Env>;
