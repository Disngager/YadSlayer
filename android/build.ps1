$env:JAVA_HOME='C:\Program Files\Eclipse Adoptium\jdk-17.0.21.9-hotspot'
if(-not $env:ANDROID_HOME){$env:ANDROID_HOME="$env:LOCALAPPDATA\Android\Sdk"}
Set-Location C:\YAdSlayer\android
& C:\Gradle\gradle-8.11.1\bin\gradle.bat assembleDebug --no-daemon --console=plain *> C:\YAdSlayer\android\build.log
Add-Content C:\YAdSlayer\android\build.log "EXIT=$LASTEXITCODE"
