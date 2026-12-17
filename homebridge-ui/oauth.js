'use strict';

/**
 * Google sign-in helpers for the plugin's settings page (homebridge-ui).
 *
 * Two connections use two different refresh tokens, made with the same OAuth client:
 *   nest - the Smart Device Management API (devices, live streams, events)
 *   home - the Google Home API (camera on/off)
 *
 * Google only lets this OAuth client redirect to https://www.google.com, so sign-in ends on a
 * google.com page. The person copies that page's address back into the settings page and
 * extractCode() pulls the code out of it. Nothing here logs or returns the client secret.
 */

const REDIRECT = 'https://www.google.com';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const NEST_SCOPES = 'https://www.googleapis.com/auth/sdm.service+https://www.googleapis.com/auth/pubsub';
const HOME_SCOPE = 'https://www.googleapis.com/auth/home.platform.v2';

function buildAuthUrl(kind, { clientId, projectId }) {
    if (!clientId) throw new Error('Client ID is missing.');
    if (kind === 'nest') {
        if (!projectId) throw new Error('SDM Project ID is missing.');
        // The Nest permissions page needs both scopes, joined by "+", not percent-encoded.
        return 'https://nestservices.google.com/partnerconnections/' + encodeURIComponent(projectId) + '/auth' +
            '?redirect_uri=' + REDIRECT + '&access_type=offline&prompt=consent' +
            '&client_id=' + encodeURIComponent(clientId) + '&response_type=code' +
            '&scope=' + NEST_SCOPES;
    }
    if (kind === 'home') {
        return 'https://accounts.google.com/o/oauth2/v2/auth' +
            '?client_id=' + encodeURIComponent(clientId) +
            '&redirect_uri=' + encodeURIComponent(REDIRECT) +
            '&response_type=code&access_type=offline&prompt=consent' +
            '&scope=' + encodeURIComponent(HOME_SCOPE);
    }
    throw new Error('Unknown connection type.');
}

// Accepts the whole address from the google.com page, just its query string, or the bare code.
function extractCode(pasted) {
    let text = String(pasted || '').trim();
    if (!text) throw new Error('Nothing was pasted.');
    const match = text.match(/[?&]?code=([^&\s]+)/);
    if (match) text = match[1];
    try {
        text = decodeURIComponent(text);
    } catch (e) {
        // leave it as pasted
    }
    if (!/^[A-Za-z0-9_\-/.]+$/.test(text) || text.length < 10) {
        throw new Error('That does not look like the sign-in address or code. Copy the full address from the google.com page.');
    }
    return text;
}

async function postForm(body) {
    let response;
    try {
        response = await fetch(TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(body).toString(),
        });
    } catch (e) {
        const error = new Error('Could not reach Google. Check the Raspberry Pi has internet access.');
        error.kind = 'network';
        throw error;
    }
    let data = {};
    try {
        data = await response.json();
    } catch (e) {
        // not JSON
    }
    return { ok: response.ok, status: response.status, data };
}

async function exchangeCode({ clientId, clientSecret, code }) {
    if (!clientId || !clientSecret) throw new Error('Client ID and Client Secret must be filled in first.');
    const result = await postForm({
        client_id: clientId,
        client_secret: clientSecret,
        code: code,
        grant_type: 'authorization_code',
        redirect_uri: REDIRECT,
    });
    if (!result.ok) {
        const why = result.data.error === 'invalid_grant'
            ? 'The code was already used or has expired. Start the sign-in again and paste the new address right away.'
            : result.data.error === 'invalid_client'
                ? 'Google did not accept the Client ID / Client Secret. Check them in the settings.'
                : 'Google refused the code (' + (result.data.error || 'HTTP ' + result.status) + ').';
        throw new Error(why);
    }
    if (!result.data.refresh_token) {
        throw new Error('Google did not return a refresh token. Start again and approve every permission.');
    }
    return result.data.refresh_token;
}

// Tries to turn a saved refresh token into an access token, to tell whether it still works.
async function checkRefreshToken({ clientId, clientSecret, refreshToken }) {
    if (!refreshToken) return { state: 'missing' };
    if (!clientId || !clientSecret) return { state: 'incomplete' };
    try {
        const result = await postForm({
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: refreshToken,
            grant_type: 'refresh_token',
        });
        if (result.ok) return { state: 'ok' };
        if (result.data.error === 'invalid_grant') return { state: 'expired' };
        if (result.data.error === 'invalid_client') return { state: 'badClient' };
        return { state: 'error', detail: result.data.error || 'HTTP ' + result.status };
    } catch (e) {
        return { state: 'network' };
    }
}

module.exports = { buildAuthUrl, extractCode, exchangeCode, checkRefreshToken, REDIRECT };
