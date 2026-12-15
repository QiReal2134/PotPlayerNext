param()
$root = Split-Path $PSScriptRoot -Parent
$manifest = Get-Content -LiteralPath (Join-Path $root 'formats/media-formats.json') -Raw | ConvertFrom-Json
$types = @{ image = @($manifest.associations.image); video = @($manifest.associations.video) }
foreach ($key in 'image','video') {
    $known = if ($key -eq 'image') { @($manifest.images)+@($manifest.platformImages) } else { @($manifest.videos) }
    if (!$types[$key].Count -or ($types[$key] | Where-Object { $_ -notin $known })) { throw "Invalid association list for $key" }
}
return $types
