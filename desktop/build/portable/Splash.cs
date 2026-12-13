// 便携版启动画面：应用包解压期间立即显示，解压完成后由便携版启动器写入标志文件后自动关闭。
// 由 scripts/build-portable.ps1 使用 .NET Framework 的 csc.exe 编译为无控制台窗口的小体积 exe。
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal static class SplashProgram
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [STAThread]
    private static void Main(string[] args)
    {
        try
        {
            // 高 DPI 下按物理像素绘制，避免整窗被位图拉伸后发虚
            SetProcessDPIAware();
        }
        catch (Exception)
        {
            // 极旧系统缺少该 API 时忽略，按默认 DPI 渲染
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        // 第一个参数为解压完成标志文件路径；为空时只按超时自动关闭
        string flagPath = args.Length > 0 ? args[0] : string.Empty;
        Application.Run(new SplashForm(flagPath));
    }
}

internal sealed class SplashForm : Form
{
    private const int WindowWidth = 380;
    private const int WindowHeight = 260;
    private const float SpinnerRadius = 13f;
    private const float SpinnerCenterY = 152f;
    private const int MaxLifetimeSeconds = 300;

    private readonly string flagPath;
    private readonly Stopwatch lifetime = Stopwatch.StartNew();
    private readonly Timer spinTimer;
    private readonly Timer flagTimer;
    private readonly Font titleFont = new Font("Segoe UI", 15f, FontStyle.Bold, GraphicsUnit.Point);
    private readonly Font subtitleFont = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular, GraphicsUnit.Point);
    private readonly Font statusFont = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular, GraphicsUnit.Point);
    private float angle;

    public SplashForm(string flagPath)
    {
        this.flagPath = flagPath ?? string.Empty;

        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(WindowWidth, WindowHeight);
        BackColor = Color.FromArgb(8, 9, 12);
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        Text = "Tree Thinking";

        spinTimer = new Timer();
        spinTimer.Interval = 40;
        spinTimer.Tick += OnSpinTick;

        flagTimer = new Timer();
        flagTimer.Interval = 150;
        flagTimer.Tick += OnFlagTick;
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        spinTimer.Start();
        flagTimer.Start();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;

        using (Pen border = new Pen(Color.FromArgb(26, 29, 35)))
        {
            g.DrawRectangle(border, 0, 0, ClientSize.Width - 1, ClientSize.Height - 1);
        }

        DrawCenteredText(g, "Tree Thinking", titleFont, Color.FromArgb(94, 234, 212), 56);
        DrawCenteredText(g, "树状对话画布", subtitleFont, Color.FromArgb(139, 144, 153), 98);

        RectangleF arcRect = new RectangleF(
            ClientSize.Width / 2f - SpinnerRadius,
            SpinnerCenterY - SpinnerRadius,
            SpinnerRadius * 2f,
            SpinnerRadius * 2f);

        using (Pen track = new Pen(Color.FromArgb(38, 94, 234, 212), 2.6f))
        {
            g.DrawEllipse(track, arcRect);
        }

        using (Pen arc = new Pen(Color.FromArgb(94, 234, 212), 2.6f))
        {
            arc.StartCap = LineCap.Round;
            arc.EndCap = LineCap.Round;
            g.DrawArc(arc, arcRect, angle, 100f);
        }

        DrawCenteredText(g, "正在准备运行环境…", statusFont, Color.FromArgb(199, 203, 209), 180);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            titleFont.Dispose();
            subtitleFont.Dispose();
            statusFont.Dispose();
        }
        base.Dispose(disposing);
    }

    /// <summary>以窗口宽度水平居中绘制单行文字。</summary>
    private void DrawCenteredText(Graphics g, string text, Font font, Color color, int top)
    {
        Rectangle bounds = new Rectangle(0, top, ClientSize.Width, font.Height + 6);
        TextRenderer.DrawText(
            g,
            text,
            font,
            bounds,
            color,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.Top | TextFormatFlags.NoPadding | TextFormatFlags.SingleLine);
    }

    /// <summary>旋转进度环。</summary>
    private void OnSpinTick(object sender, EventArgs e)
    {
        angle = (angle + 12f) % 360f;
        Invalidate();
    }

    /// <summary>轮询标志文件；解压完成或超时后关闭窗口。</summary>
    private void OnFlagTick(object sender, EventArgs e)
    {
        if (lifetime.Elapsed.TotalSeconds > MaxLifetimeSeconds)
        {
            Close();
            return;
        }
        if (flagPath.Length == 0)
        {
            return;
        }
        try
        {
            if (File.Exists(flagPath))
            {
                Close();
            }
        }
        catch (Exception)
        {
            // 标志文件暂不可读时继续等待，下一轮再试
        }
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        spinTimer.Stop();
        flagTimer.Stop();
        base.OnFormClosed(e);
    }
}
