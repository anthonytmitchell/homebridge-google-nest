# Creates the Google Home refresh token for the plugin's camera on/off control.
#
# - Talks only to accounts.google.com and oauth2.googleapis.com.
# - Your client secret is typed hidden. The refresh token is COPIED TO YOUR CLIPBOARD and never
#   printed, so it does not sit in your terminal scrollback. Paste it into the plugin setting
#   "Google Home refresh token", then clear your clipboard.
# - Use the same Client ID and Client Secret as the plugin's SDM settings (the OAuth client in your
#   Google Cloud project). The scope requested is https://www.googleapis.com/auth/home.platform.v2.

$ErrorActionPreference = 'Stop'
$redirect = 'https://www.google.com'
$scope = 'https://www.googleapis.com/auth/home.platform.v2'

$clientId = (Read-Host 'OAuth Client ID').Trim()
$secureSecret = Read-Host 'OAuth Client Secret (hidden)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureSecret)
$clientSecret = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)

$authUrl = 'https://accounts.google.com/o/oauth2/v2/auth' +
    '?client_id=' + [uri]::EscapeDataString($clientId) +
    '&redirect_uri=' + [uri]::EscapeDataString($redirect) +
    '&response_type=code&access_type=offline&prompt=consent' +
    '&scope=' + [uri]::EscapeDataString($scope)

Write-Host ''
Write-Host 'Opening Google sign-in. Sign in with the account that owns your Google Home, approve access,'
Write-Host 'then copy the text after "code=" and before "&scope" from the address bar of the google.com page.'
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
    Write-Host 'Google did not return a refresh token. Run this again and approve the consent screen fully.' -ForegroundColor Red
    exit 1
}

Set-Clipboard -Value $token.refresh_token
$clientSecret = $null
Write-Host ''
Write-Host 'Done. The refresh token is on your clipboard (it was not printed).' -ForegroundColor Green
Write-Host 'Paste it into the plugin setting "Google Home refresh token", save, and restart Homebridge.'
Write-Host 'Afterwards clear your clipboard by copying something else.'
