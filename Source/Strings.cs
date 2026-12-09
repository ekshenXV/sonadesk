using System.Collections.Generic;

namespace MicEffects
{
    // Text the window shell shows itself. The page carries its own strings in locales.js.
    internal static class Strings
    {
        private static readonly Dictionary<string, string[]> Text = new Dictionary<string, string[]>
        {
            ["open"] = new[] { "Открыть", "Open" },
            ["exit"] = new[] { "Выйти", "Exit" },
            ["selectFolder"] = new[] { "Выбери папку .vst3", "Choose the .vst3 folder" },
            ["selectEffect"] = new[] { "Выбери эффект VST2 или VST3", "Choose a VST2 or VST3 effect" },
            ["vstFilter"] = new[] { "Плагины VST2 / VST3", "VST2 / VST3 plug-ins" },
            ["audioLaunchFailed"] = new[] { "Не удалось запустить аудиосистему. Проверь папку программы.", "Could not start the audio engine. Check the application folder." },
            ["audioDuplicate"] = new[] { "Закрой предыдущую версию SonaDesk через значок в трее и перезапусти программу.", "Exit the previous SonaDesk instance from the system tray, then restart the app." },
            ["webViewMissing"] = new[] {
                "Для окна SonaDesk нужен Microsoft Edge WebView2 Runtime. Открыть страницу загрузки Microsoft? После установки запусти SonaDesk ещё раз.",
                "SonaDesk needs the Microsoft Edge WebView2 Runtime. Open the Microsoft download page? Start SonaDesk again after installing it." },
            ["webViewFailed"] = new[] {
                "Не удалось открыть окно SonaDesk. Проверь, что установлен Microsoft Edge WebView2 Runtime.",
                "Could not open the SonaDesk window. Check that the Microsoft Edge WebView2 Runtime is installed." },
            ["updateFailed"] = new[] { "Не удалось завершить обновление. Файлы восстановления сохранены в папке ", "The update could not finish. Recovery files are in " }
        };

        internal static string Get(string language, string key) =>
            Text.TryGetValue(key, out string[] value) ? value[language == "en" ? 1 : 0] : key;
    }
}
