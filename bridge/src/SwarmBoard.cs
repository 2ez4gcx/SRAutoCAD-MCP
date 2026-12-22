// SwarmRebuild - the board at the left of the view: what is rebuilt, the time, and each cursor with its job and how far
// it is. A transient like the cursors: never part of the drawing.
using System;
using System.Collections.Generic;
using System.Text;
using Autodesk.AutoCAD.Colors;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using TransientManager = Autodesk.AutoCAD.GraphicsInterface.TransientManager;
using TransientDrawingMode = Autodesk.AutoCAD.GraphicsInterface.TransientDrawingMode;

namespace AcadMcp.SwarmRebuild
{
    internal sealed class Board : IDisposable
    {
        const int NameWidth = 21, BarWidth = 8;
        const double CharWidth = 0.87;            // of Consolas, in text heights
        const double Columns = NameWidth + BarWidth + 8, Margin = 0.02, Top = 0.05;

        /// <summary>Text height as a share of the view height: smaller when the crew is large.</summary>
        static double TextShare(int rows) { return Math.Min(0.0125, 0.85 / ((rows + 5) * 1.7)); }

        /// <summary>Width the board takes, as a share of the view height.</summary>
        public static double WidthShare(int rows) { return Columns * CharWidth * TextShare(rows) * 1.05 + 2 * Margin; }

        /// <summary>Where the cursor of a row starts: beside its line on the board.</summary>
        public static Point3d Beside(Point3d center, double height, double ratio, int rows, int row)
        {
            return new Point3d(center.X - height * ratio / 2 + WidthShare(rows) * height,
                               center.Y + height / 2 - (Top + TextShare(rows) * (4.5 + row) * 5 / 3) * height, 0);
        }

        readonly TransientManager _tm;
        readonly IntegerCollection _vps;
        readonly bool _en;
        readonly string _title, _file;
        MText _text;
        string _shown = "";
        double _at;

        public Board(string title, string file, bool en, ObjectId style, TransientManager tm, IntegerCollection vps)
        {
            _tm = tm;
            _vps = vps;
            _en = en;
            _title = title;
            _file = Cut(file, NameWidth + BarWidth + 6);
            _text = new MText
            {
                TextStyleId = style, Attachment = AttachmentPoint.TopLeft, Contents = " ",
                BackgroundFill = true, UseBackgroundColor = false, BackgroundScaleFactor = 1.5,
                LineSpacingStyle = LineSpacingStyle.Exactly, LineSpacingFactor = 1,
                BackgroundFillColor = Color.FromRgb(28, 31, 38), Color = Color.FromRgb(228, 231, 236),
            };
            _tm.AddTransient(_text, TransientDrawingMode.DirectTopmost, 128, _vps);
        }

        /// <summary>center, height, ratio: of the view now. Written four times a second, moved with the view at once.</summary>
        public void Update(Point3d center, double height, double ratio, double now, double elapsed, double target, int drawn, int total, List<Agent> agents)
        {
            if (_text == null) return;
            double h = height * TextShare(agents.Count);
            var corner = new Point3d(center.X - height * ratio / 2 + Margin * height, center.Y + height / 2 - Top * height, 0);
            bool moved = Math.Abs(h - _text.TextHeight) > h * 0.01 || corner.DistanceTo(_text.Location) > height * 0.002;
            if (moved) { _text.TextHeight = h; _text.Location = corner; }

            bool wrote = false;
            if (now - _at >= 0.25 || _shown == "")
            {
                _at = now;
                string s = Write(elapsed, target, drawn, total, agents);
                if (s != _shown) { _text.Contents = _shown = s; wrote = true; }
            }
            if (moved || wrote) _tm.UpdateTransient(_text, _vps);
        }

        string Write(double elapsed, double target, int drawn, int total, List<Agent> agents)
        {
            var sb = new StringBuilder("{\\fConsolas|b0|i0|c163|p49;");
            // what it is, so that nobody takes the show for a drawing being designed
            sb.Append("{\\fConsolas|b1|i0|c163|p49;").Append(_title).Append("}\\P");
            sb.Append(Ink.Code(0x9AA2B1)).Append(Ink.Escape(_file)).Append("\\P");
            sb.Append(Clock(elapsed)).Append(" / ").Append(Clock(target)).Append("   ").Append(drawn).Append("/").Append(total)
              .Append(_en ? " objects" : " đối tượng").Append("\\P\\P").Append(Ink.Code(0xE4E7EC));
            for (int i = 0; i < agents.Count; i++)
            {
                Agent a = agents[i];
                string wait = a.WaitsFor;
                sb.Append(Ink.Code(a.Rgb)).Append("■ ");
                sb.Append(Ink.Code(wait != null ? 0x8B93A1 : 0xE4E7EC)).Append(Ink.Escape(Cut(a.Name, NameWidth - 1).PadRight(NameWidth)));
                if (wait != null) sb.Append(Ink.Escape(Cut((_en ? "waits: " : "chờ ") + wait, BarWidth + 6)));
                else
                {
                    int full = Math.Min(BarWidth, (int)Math.Floor(a.Share * BarWidth + 1e-9));
                    sb.Append(Ink.Code(a.Rgb)).Append(new string('▄', full)).Append(Ink.Code(0x4B5260)).Append(new string('▄', BarWidth - full));
                    sb.Append(Ink.Code(0xE4E7EC)).Append(a.Finished ? (_en ? " done" : " xong") : ((int)(a.Share * 100) + "%").PadLeft(5));
                }
                if (i < agents.Count - 1) sb.Append("\\P");
            }
            return sb.Append("}").ToString();
        }

        static string Clock(double s) { int n = (int)Math.Max(0, Math.Round(s)); return n / 60 + ":" + (n % 60).ToString("00"); }

        static string Cut(string s, int n) { return s.Length <= n ? s : s.Substring(0, n - 1) + "…"; }

        public void Dispose()
        {
            if (_text == null) return;
            _tm.EraseTransient(_text, _vps);
            _text.Dispose();
            _text = null;
        }
    }
}
