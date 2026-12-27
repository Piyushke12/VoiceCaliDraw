# Plays a meeting transcript out loud (a different voice per speaker) so VoiceCalidraw can "listen" through the microphone.
# usage: powershell -File scripts/meeting/play.ps1 [-File scripts/meeting/checkout-design.json] [-Wav out.wav] [-Gap 1.2]
param([string]$File = "scripts/meeting/checkout-design.json", [string]$Wav = "", [double]$Gap = 1.2)
Add-Type -AssemblyName System.Speech
$m = Get-Content $File -Raw | ConvertFrom-Json
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices = @("Microsoft Zira Desktop", "Microsoft David Desktop", "Microsoft Hazel Desktop")
$who = @{}
if ($Wav) { $s.SetOutputToWaveFile((Resolve-Path -LiteralPath (Split-Path -Parent $Wav) -ErrorAction SilentlyContinue).Path + "\" + (Split-Path -Leaf $Wav)) }
$silence = New-Object System.Speech.Synthesis.PromptBuilder
$silence.AppendBreak([TimeSpan]::FromSeconds($Gap))
foreach ($t in $m.turns) {
  $name = $t[0]
  if (-not $who.ContainsKey($name)) { $who[$name] = $voices[$who.Count % $voices.Count] }
  $s.SelectVoice($who[$name])
  $s.Rate = 0
  Write-Host ("{0}: {1}" -f $name, $t[1])
  $s.Speak($t[1])
  $s.Speak($silence)
}
$s.Dispose()
