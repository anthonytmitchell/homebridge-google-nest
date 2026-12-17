# Creates a NEW refresh token for the plugin's main Nest (SDM) connection, the one that goes in the
# plugin setting "Refresh Token". Use it if that token was lost or overwritten.
#
# This is NOT the Google Home token. The two are different tokens with different permissions:
#   "Refresh Token"               -> this script       (Nest devices and events: sdm.service + pubsub)
#   "Google Home refresh token"   -> get-home-refresh-token.ps1 (camera on/off: home.platform.v2)
#
# - Talks only to nestservices.google.com and oauth2.googleapis.com.
# - Your client secret is typed hidden. The refresh token is COPIED TO YOUR CLIPBOARD and never printed.
# - During sign-in Google shows a Nest permissions page: turn ON every device you want in HomeKit.

$ErrorActionPreference = 'Stop'
$redirect = 'https://www.google.com'

$projectId = (Read-Host 'SDM Project ID (the UUID from the Device Access console)').Trim()
$clientId = (Read-Host 'OAuth Client ID').Trim()
$secureSecret = Read-Host 'OAuth Client Secret (hidden)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureSecret)
$clientSecret = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)

# Both scopes are required: sdm.service for the devices and pubsub for events.
$authUrl = 'https://nestservices.google.com/partnerconnections/' + [uri]::EscapeDataString($projectId) + '/auth' +
    '?redirect_uri=' + $redirect + '&access_type=offline&prompt=consent' +
    '&client_id=' + [uri]::EscapeDataString($clientId) + '&response_type=code' +
    '&scope=https://www.googleapis.com/auth/sdm.service+https://www.googleapis.com/auth/pubsub'

Write-Host ''
Write-Host 'Opening the Nest permissions page. Turn on every device you want, approve, then copy the text after'
Write-Host '"code=" and before "&scope" from the address bar of the google.com page you land on.'
Write-Host ''
Start-Process $authUrl

$code = [uri]::UnescapeDataString((Read-Host 'Paste the code').Trim())

try {
    $token = Invoke-RestMethod -Method Post -Uri 'https://oauth2.googleapis.com/token' -Body @{
        client_id     = $clientId
        client_secret = $clientSecret
        code          = $code
        grant_type    = 'authorization_code'
        redirect_uri  = $redirect
    }
} catch {
    Write-Host 'Token exchange failed. Use a fresh code, and check the client details.' -ForegroundColor Red
    Write-Host $_.Exception.Message
    exit 1
}

if (-not $token.refresh_token) {
    Write-Host 'Google did not return a refresh token. Run this again and approve everything.' -ForegroundColor Red
    exit 1
}

Set-Clipboard -Value $token.refresh_token
$clientSecret = $null
Write-Host ''
Write-Host 'Done. The refresh token is on your clipboard (it was not printed).' -ForegroundColor Green
Write-Host 'Paste it into the plugin setting "Refresh Token" (NOT the Google Home one), save, and restart Homebridge.'
