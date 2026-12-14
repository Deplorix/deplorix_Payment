$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$envPath = Join-Path $projectRoot ".env"

if (Test-Path $envPath) {
    Write-Error ".env already exists. It was left unchanged; edit it directly if you need to update settings."
    exit 1
}

function Read-SecretText([string]$Prompt) {
    $secureValue = Read-Host $Prompt -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureValue)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
}

function ConvertTo-DotEnvValue([string]$Value) {
    $escaped = $Value.Replace("\", "\\").Replace('"', '\"')
    return '"' + $escaped + '"'
}

Write-Host "DeploriX payment portal setup" -ForegroundColor Cyan
Write-Host "Values are saved only in this folder's ignored .env file. Do not share that file."
Write-Host "Get the MongoDB URI from your database provider and allow this computer's IP address."
Write-Host "Use Razorpay test keys for test payments. Never share your key secret."

$mongoUri = Read-SecretText "MongoDB connection URI"
if ($mongoUri -notmatch '^mongodb(\+srv)?://\S+$') {
    Write-Error "Enter a valid mongodb:// or mongodb+srv:// connection URI."
    exit 1
}

$razorpayKeyId = Read-Host "Razorpay Key ID (rzp_test_... or rzp_live_...)"
if ($razorpayKeyId -notmatch '^rzp_(test|live)_[A-Za-z0-9]+$') {
    Write-Error "Enter a Razorpay test or live Key ID from the Razorpay Dashboard."
    exit 1
}

$razorpayKeySecret = Read-SecretText "Razorpay Key Secret"
if ([string]::IsNullOrWhiteSpace($razorpayKeySecret)) {
    Write-Error "Razorpay Key Secret is required."
    exit 1
}

$adminPassword = Read-SecretText "Choose an admin password (at least 12 characters)"
if ($adminPassword.Length -lt 12) {
    Write-Error "Admin password must be at least 12 characters."
    exit 1
}

$secretBytes = New-Object byte[] 48
$random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $random.GetBytes($secretBytes)
    $sessionSecret = [Convert]::ToBase64String($secretBytes)
}
finally {
    $random.Dispose()
    [Array]::Clear($secretBytes, 0, $secretBytes.Length)
}

$lines = @(
    "MONGODB_URI=$(ConvertTo-DotEnvValue $mongoUri)"
    "MONGODB_DB=deplorix_payment"
    "ADMIN_PASSWORD=$(ConvertTo-DotEnvValue $adminPassword)"
    "SESSION_SECRET=$(ConvertTo-DotEnvValue $sessionSecret)"
    "RAZORPAY_KEY_ID=$(ConvertTo-DotEnvValue $razorpayKeyId)"
    "RAZORPAY_KEY_SECRET=$(ConvertTo-DotEnvValue $razorpayKeySecret)"
    "ORGANIZATION_NAME=$(ConvertTo-DotEnvValue 'DeploriX Technologies')"
    "PORT=4174"
)

$encoding = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($envPath, ($lines -join [Environment]::NewLine) + [Environment]::NewLine, $encoding)

Write-Host ".env created. Start the portal with: npm run dev" -ForegroundColor Green
