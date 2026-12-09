using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace MicEffects
{
    // The tray menu in the window's palette: rounded rows on the popover colour of the current theme.
    internal sealed class TrayMenu : IDisposable
    {
        private readonly ToolStripMenuItem open;
        private readonly ToolStripMenuItem exit;
        private readonly Renderer renderer = new Renderer();
        private string language;

        internal ContextMenuStrip Menu { get; }

        internal TrayMenu(string theme, string language, Action show, Action quit)
        {
            Menu = new ContextMenuStrip
            {
                ShowImageMargin = false, ShowCheckMargin = false, Renderer = renderer,
                Font = new Font("Segoe UI", 9.5f), DropShadowEnabled = false
            };
            float scale = Menu.DeviceDpi / 96f;
            int Px(float value) => (int)Math.Round(value * scale);
            Menu.Padding = new Padding(Px(5), Px(5), Px(5), Px(5));
            open = new ToolStripMenuItem("", null, (_, __) => show()) { Font = new Font("Segoe UI Semibold", 9.5f) };
            exit = new ToolStripMenuItem("", null, (_, __) => quit());
            foreach (var item in new[] { open, exit })
            {
                item.Padding = new Padding(Px(14), Px(6), Px(28), Px(6));
                item.Margin = new Padding(0, Px(1), 0, Px(1));
            }
            Menu.Items.AddRange(new ToolStripItem[] { open, new ToolStripSeparator(), exit });
            Menu.HandleCreated += (_, __) => renderer.Frame(Menu.Handle);
            Theme = theme;
            Language = language;
        }

        internal string Theme
        {
            set
            {
                renderer.Dark = value == "dark";
                if (Menu.IsHandleCreated) renderer.Frame(Menu.Handle);
                Menu.Invalidate();
            }
        }

        internal string Language
        {
            get => language;
            set
            {
                language = value;
                open.Text = Strings.Get(value, "open");
                exit.Text = Strings.Get(value, "exit");
            }
        }

        public void Dispose() => Menu.Dispose();

        private sealed class Renderer : ToolStripRenderer
        {
            // Popover, line, ink and control colours of style.css.
            private static readonly Color[] Light = { Hex("#f6faff"), Hex("#cad6e7"), Hex("#18243a"), Hex("#d9e6f6") };
            private static readonly Color[] DarkPalette = { Hex("#1e2b3d"), Hex("#34475d"), Hex("#eaf2fd"), Hex("#354b64") };
            internal bool Dark;
            private Color[] Palette => Dark ? DarkPalette : Light;

            private static Color Hex(string value) => ColorTranslator.FromHtml(value);

            [DllImport("dwmapi.dll")]
            private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

            // Windows 11 rounds the popup and outlines it; older versions keep square corners.
            internal void Frame(IntPtr handle)
            {
                Color line = Palette[1];
                int dark = Dark ? 1 : 0, round = 2, border = line.R | line.G << 8 | line.B << 16;
                DwmSetWindowAttribute(handle, 20, ref dark, sizeof(int));
                DwmSetWindowAttribute(handle, 33, ref round, sizeof(int));
                DwmSetWindowAttribute(handle, 34, ref border, sizeof(int));
            }

            protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
            {
                using (var brush = new SolidBrush(Palette[0])) e.Graphics.FillRectangle(brush, e.AffectedBounds);
            }

            protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) { }

            protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
            {
                if (!e.Item.Selected || !e.Item.Enabled) return;
                float scale = e.ToolStrip.DeviceDpi / 96f;
                float inset = 5 * scale, x = e.Item.Bounds.X;
                var box = new RectangleF(inset - x, scale, e.ToolStrip.ClientSize.Width - 2 * inset, e.Item.Height - 2 * scale);
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                using (var path = Rounded(box, 6 * scale))
                using (var brush = new SolidBrush(Palette[3]))
                    e.Graphics.FillPath(brush, path);
            }

            protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
            {
                float scale = e.ToolStrip.DeviceDpi / 96f;
                int y = e.Item.Height / 2, inset = (int)(10 * scale), x = e.Item.Bounds.X;
                using (var pen = new Pen(Palette[1])) e.Graphics.DrawLine(pen, inset - x, y, e.ToolStrip.ClientSize.Width - inset - x, y);
            }

            protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
            {
                var row = new Rectangle(e.Item.Padding.Left, 0, Math.Max(0, e.Item.Width - e.Item.Padding.Left), e.Item.Height);
                TextRenderer.DrawText(e.Graphics, e.Text, e.TextFont, row, Palette[2],
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding);
            }

            private static GraphicsPath Rounded(RectangleF box, float radius)
            {
                var path = new GraphicsPath();
                float d = radius * 2;
                path.AddArc(box.Left, box.Top, d, d, 180, 90);
                path.AddArc(box.Right - d, box.Top, d, d, 270, 90);
                path.AddArc(box.Right - d, box.Bottom - d, d, d, 0, 90);
                path.AddArc(box.Left, box.Bottom - d, d, d, 90, 90);
                path.CloseFigure();
                return path;
            }
        }
    }
}
