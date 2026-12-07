<#
.SYNOPSIS
  Logical backup of the database (pg_dump), and restore of a backup into a SEPARATE, EMPTY database.

.DESCRIPTION
  Backup   reads DATABASE_URL and writes a custom-format dump plus its SHA-256 checksum. Read-only.
  Restore  reads RESTORE_DATABASE_URL. Refused unless that database is provably not the one in
           DATABASE_URL, its name ends in "_restore", and it contains no tables. Nothing is dropped.

  Connection details are passed through PG* environment variables, never on the command line, so
  passwords do not show up in the process list. URLs are never printed. Dumps contain customer data:
  keep them encrypted, outside the repository.

.EXAMPLE
  $env:DATABASE_URL = "<session or direct connection URL>"
  .\scripts\backup-db.ps1 -OutDir D:\backups

.EXAMPLE
  $env:RESTORE_DATABASE_URL = "postgresql://user:password@localhost:5432/luxe_restore"
  .\scripts\backup-db.ps1 -Action Restore -File D:\backups\luxe-20261129-120000.dump
#>
[CmdletBinding()]
param(
  [ValidateSet("Backup", "Restore")] [string] $Action = "Backup",
  [string] $OutDir,
  [string] $File
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function ConvertTo-PgTarget([string] $Url, [string] $Name) {
  if ([string]::IsNullOrWhiteSpace($Url)) { throw "$Name is not set." }
  $uri = $null
  if (-not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref] $uri) -or $uri.Scheme -notin @("postgres", "postgresql")) { throw "$Name is not a postgres URL." }
  $parts = $uri.UserInfo.Split(":", 2)
  $password = ""
  if ($parts.Length -gt 1) { $password = [Uri]::UnescapeDataString($parts[1]) }
  $port = "5432"
  if ($uri.Port -gt 0) { $port = [string] $uri.Port }
  $sslMode = ""
  if ($uri.Query -match "[?&]sslmode=([a-z-]+)") { $sslMode = $Matches[1] }
  $database = [Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart("/"))
  if (-not $database) { throw "$Name has no database name." }
  return @{ Host = $uri.Host.ToLowerInvariant(); Port = $port; User = [Uri]::UnescapeDataString($parts[0]); Password = $password; Database = $database; SslMode = $sslMode }
}

function Set-PgEnvironment($Target) {
  $env:PGHOST = $Target.Host
  $env:PGPORT = $Target.Port
  $env:PGUSER = $Target.User
  $env:PGPASSWORD = $Target.Password
  $env:PGDATABASE = $Target.Database
  if ($Target.SslMode) { $env:PGSSLMODE = $Target.SslMode }
}

function Clear-PgEnvironment {
  foreach ($name in "PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE", "PGSSLMODE") { [Environment]::SetEnvironmentVariable($name, $null, "Process") }
}

try {
  if ($Action -eq "Backup") {
    if (-not $OutDir) { throw "Give -OutDir (a folder outside the repository)." }
    if (-not (Test-Path -LiteralPath $OutDir -PathType Container)) { throw "Folder not found: $OutDir" }
    $source = ConvertTo-PgTarget $env:DATABASE_URL "DATABASE_URL"
    if ($source.Port -eq "6543") { throw "Port 6543 is a transaction pooler; pg_dump needs the session or direct connection URL." }
    Set-PgEnvironment $source
    $dump = Join-Path $OutDir ("luxe-{0}.dump" -f (Get-Date -Format "yyyyMMdd-HHmmss"))
    & pg_dump --format=custom --no-owner --no-privileges --schema=public --file=$dump
    if ($LASTEXITCODE -ne 0) { throw "pg_dump failed (exit $LASTEXITCODE). Do not keep the partial file." }
    # A dump that cannot be listed cannot be restored.
    & pg_restore --list $dump | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "The dump cannot be read back (exit $LASTEXITCODE)." }
    $hash = (Get-FileHash -LiteralPath $dump -Algorithm SHA256).Hash
    Set-Content -LiteralPath "$dump.sha256" -Value $hash -Encoding ascii
    Write-Output "Backup written: $dump"
    Write-Output "SHA-256: $hash"
  }
  else {
    if (-not $File -or -not (Test-Path -LiteralPath $File -PathType Leaf)) { throw "Give -File (a dump made by this script)." }
    $live = ConvertTo-PgTarget $env:DATABASE_URL "DATABASE_URL"
    $target = ConvertTo-PgTarget $env:RESTORE_DATABASE_URL "RESTORE_DATABASE_URL"
    # Ports are ignored on purpose: a pooler and the direct port reach the same database.
    if ($env:RESTORE_DATABASE_URL -eq $env:DATABASE_URL -or ($target.Host -eq $live.Host -and $target.Database -eq $live.Database)) { throw "Refused: RESTORE_DATABASE_URL is the database in DATABASE_URL." }
    if ($target.Database -notmatch "_restore$") { throw "Refused: the target database name must end in _restore." }
    if (Test-Path -LiteralPath "$File.sha256") {
      $expected = (Get-Content -LiteralPath "$File.sha256" -TotalCount 1).Trim()
      if ((Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $expected) { throw "Refused: the dump does not match its checksum." }
    }
    Set-PgEnvironment $target
    $tables = & psql --no-psqlrc --tuples-only --no-align --command "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"
    if ($LASTEXITCODE -ne 0) { throw "Cannot connect to the target database." }
    if (([string] $tables).Trim() -ne "0") { throw "Refused: the target database is not empty." }
    # Every database already has a public schema, so its CREATE SCHEMA entry is left out of the restore list.
    $list = [IO.Path]::GetTempFileName()
    try {
      & pg_restore --list $File | Where-Object { $_ -notmatch "SCHEMA - public" } | Set-Content -LiteralPath $list -Encoding ascii
      & pg_restore --no-owner --no-privileges --exit-on-error --single-transaction --use-list=$list --dbname=$($target.Database) $File
      if ($LASTEXITCODE -ne 0) { throw "pg_restore failed (exit $LASTEXITCODE). Nothing was committed." }
    }
    finally { Remove-Item -LiteralPath $list -Force }
    Write-Output "Restored into $($target.Database). Continue with scripts/restore-drill.md."
  }
}
finally { Clear-PgEnvironment }
