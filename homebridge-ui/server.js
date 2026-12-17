'use strict';

/**
 * Server side of the plugin's settings page. It builds Google sign-in links, turns the code you
 * paste back into a refresh token, and checks whether saved tokens still work. The page then stores
 * the token in the plugin config. Tokens and the client secret are never logged.
 */

const { HomebridgePluginUiServer, RequestError } = require('@homebridge/plugin-ui-utils');
const oauth = require('./oauth');

class UiServer extends HomebridgePluginUiServer {
    constructor() {
        super();
        this.onRequest('/auth-url', (payload) => this.authUrl(payload));
        this.onRequest('/connect', (payload) => this.connect(payload));
        this.onRequest('/status', (payload) => this.status(payload));
        this.ready();
    }

    authUrl({ kind, clientId, projectId }) {
        try {
            return { url: oauth.buildAuthUrl(kind, { clientId, projectId }) };
        } catch (e) {
            throw new RequestError(e.message, { status: 400 });
        }
    }

    async connect({ kind, clientId, clientSecret, pasted }) {
        if (kind !== 'nest' && kind !== 'home') throw new RequestError('Unknown connection type.', { status: 400 });
        try {
            const code = oauth.extractCode(pasted);
            const refreshToken = await oauth.exchangeCode({ clientId, clientSecret, code });
            return { refreshToken };
        } catch (e) {
            throw new RequestError(e.message, { status: 400 });
        }
    }

    async status({ clientId, clientSecret, refreshToken, homeClientId, homeClientSecret, homeRefreshToken }) {
        const [nest, home] = await Promise.all([
            oauth.checkRefreshToken({ clientId, clientSecret, refreshToken }),
            oauth.checkRefreshToken({
                clientId: homeClientId || clientId,
                clientSecret: homeClientSecret || clientSecret,
                refreshToken: homeRefreshToken,
            }),
        ]);
        return { nest, home };
    }
}

(() => new UiServer())();
