# Connects Claude Desktop (stdio) to the app's local MCP server. Windows PowerShell 5.1, no extra software.
# The tool list is stored next to this file, so Claude Desktop can start before the app.
# Only protocol messages may be written to stdout. Keep this file ASCII.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$writer = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$writer.NewLine = "`n"
$writer.AutoFlush = $true

function Read-Text([string]$name) { [System.IO.File]::ReadAllText([System.IO.Path]::Combine($PSScriptRoot, $name), $utf8) }
$url = (Read-Text 'url.txt').Trim()
$server = Read-Text 'server.json'
$tools = Read-Text 'tools.json'
$protocols = @('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05')
$offline = 'Worship Presentation Assistant is not reachable. Ask the user to open the app and turn on the AI connection (MCP) in Settings.'
$lost = 'The connection to the app was lost. Check get_presentation before trying again.'

# Results are stored as JSON text and joined as text: ConvertTo-Json would change arrays and nesting.
function Send-Result([string]$id, [string]$result) { $writer.WriteLine('{"jsonrpc":"2.0","id":' + $id + ',"result":' + $result + '}') }
function Send-Error([string]$id, [int]$code, [string]$text) { $writer.WriteLine('{"jsonrpc":"2.0","id":' + $id + ',"error":{"code":' + $code + ',"message":"' + $text + '"}}') }
function Send-ToolError([string]$id, [string]$text) { Send-Result $id ('{"content":[{"type":"text","text":"' + $text + '"}],"isError":true}') }

function Send-Post([string]$body, [int]$timeout) {
  $bytes = $utf8.GetBytes($body)
  $request = [System.Net.HttpWebRequest]::Create($url)
  $request.Method = 'POST'
  $request.Proxy = $null
  $request.KeepAlive = $false
  $request.ServicePoint.Expect100Continue = $false
  $request.Timeout = $timeout
  $request.ReadWriteTimeout = $timeout
  $request.ContentType = 'application/json'
  $request.Accept = 'application/json, text/event-stream'
  $request.Headers.Add('MCP-Protocol-Version', '2025-11-25')
  $request.ContentLength = $bytes.Length
  $stream = $request.GetRequestStream()
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Close()
  $response = $request.GetResponse()
  try { (New-Object System.IO.StreamReader($response.GetResponseStream(), $utf8)).ReadToEnd() } finally { $response.Close() }
}

while ($null -ne ($line = $reader.ReadLine())) {
  if (-not $line.Trim()) { continue }
  try { $message = $line | ConvertFrom-Json } catch { Send-Error 'null' -32700 'Parse error'; continue }
  # Notifications and client responses need no answer.
  if ($null -eq $message.id -or -not $message.method) { continue }
  $id = if ($message.id -is [string]) { ConvertTo-Json -Compress $message.id } else { [string]$message.id }
  switch -CaseSensitive ($message.method) {
    'initialize' {
      $version = [string]$message.params.protocolVersion
      if ($protocols -cnotcontains $version) { $version = $protocols[0] }
      Send-Result $id ('{"protocolVersion":"' + $version + '",' + $server.TrimStart().Substring(1))
      # Lets the app show which client is connected; it does not matter if the app is closed.
      try { $null = Send-Post $line 2000 } catch { }
    }
    'ping' { Send-Result $id '{}' }
    'tools/list' { Send-Result $id $tools }
    'tools/call' {
      try {
        $answer = Send-Post $line 30000
        $null = $answer | ConvertFrom-Json
        $writer.WriteLine($answer.Trim())
      } catch {
        # After a timeout or a dropped connection the slides may already be there.
        $failure = $_.Exception
        while ($failure -and $failure -isnot [System.Net.WebException]) { $failure = $failure.InnerException }
        if ($failure -and $failure.Status -eq [System.Net.WebExceptionStatus]::ConnectFailure) { Send-ToolError $id $offline } else { Send-ToolError $id $lost }
      }
    }
    default { Send-Error $id -32601 'Method not found' }
  }
}
