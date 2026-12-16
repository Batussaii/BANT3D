# Bant3D Dashboard (Android)

App Android (WebView/Capacitor) conectada en tiempo real a:

`https://bant3d.fly.dev/BANTDASHBOARD`

Al abrir la app te pedirá usuario y contraseña (las mismas del dashboard web). Las guarda en el móvil para los siguientes accesos. Cualquier cambio de stock, pedidos o storage se refleja en el mismo backend.

## Generar APK

```powershell
cd mobile-dashboard
npm install
npx cap add android
npx cap sync android
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
cd android
.\gradlew.bat assembleDebug
```

El APK queda en:

`mobile-dashboard/android/app/build/outputs/apk/debug/app-debug.apk`
