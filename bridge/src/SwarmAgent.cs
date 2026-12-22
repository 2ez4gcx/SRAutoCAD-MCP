// SwarmRebuild - one cursor with one job: goes to an object, draws its strokes as transient graphics (nothing in the
// drawing yet), hands it to the Player, which copies the real object; waits when its job cannot start yet.
using System;
using System.Collections.Generic;
using Autodesk.AutoCAD.Colors;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using TransientManager = Autodesk.AutoCAD.GraphicsInterface.TransientManager;
using TransientDrawingMode = Autodesk.AutoCAD.GraphicsInterface.TransientDrawingMode;

namespace AcadMcp.SwarmRebuild
{
    internal sealed class Agent : IDisposable
    {
        enum State { Idle, Waiting, Travel, Draw, Done }

        const double TravelShare = 0.3;      // of the time of an object
        const double StaysAfter = 1.2;       // seconds a cursor stays after its last object

        readonly Member _member;
        readonly List<Item> _items;
        readonly Progress _progress;
        readonly double _unit, _total;       // seconds per unit of weight; weight of all it does
        readonly bool _en;
        readonly StyleMap _styles;
        readonly TransientManager _tm;
        readonly IntegerCollection _vps;

        double _size, _penW;
        State _state = State.Idle;
        int _stint, _next, _waitsFor = -1;
        Item _cur;
        double _elapsed, _travelT, _drawT, _g, _weightDone, _idle;
        bool _animate;                       // false: too short for the eye, the object just appears
        bool _shown;                         // on the screen: with a board, only once its job starts
        int _partIdx, _typed;
        Point3d _pos, _from, _shownAt;
        string _shownLabel = "";
        int _shownRgb = -1;

        Solid _arrow;
        MText _label;
        Entity _stroke;                                     // the stroke being drawn
        readonly List<Entity> _done = new List<Entity>();   // the finished strokes of the current object
        Item _doneItem;

        /// <summary>hidden: the cursor appears at 'start' when its job starts (its line on the board says that it waits).</summary>
        public Agent(Member member, Plan plan, Progress progress, Point3d start, bool hidden, double size, bool en,
                     ObjectId labelStyle, StyleMap styles, TransientManager tm, IntegerCollection vps)
        {
            _member = member;
            _items = plan.Items;
            _progress = progress;
            _unit = plan.Unit;
            _total = Math.Max(1e-9, member.Weight);
            _en = en;
            _styles = styles;
            _tm = tm;
            _vps = vps;
            _pos = _shownAt = start;

            _arrow = new Solid(start, start, start);
            _label = new MText { TextStyleId = labelStyle, Attachment = AttachmentPoint.TopLeft, BackgroundFill = true, UseBackgroundColor = false, BackgroundScaleFactor = 1.25 };
            Paint();
            Resize(size);
            if (!hidden) Show();
        }

        void Show()
        {
            _shown = true;
            _tm.AddTransient(_arrow, TransientDrawingMode.DirectTopmost, 128, _vps);
            _tm.AddTransient(_label, TransientDrawingMode.DirectTopmost, 128, _vps);
        }

        // ------------------------------------------------------------------ what the board and the status say

        Stint Now { get { return _member.Stints[Math.Min(_stint, _member.Stints.Count - 1)]; } }

        public string Name { get { return NameOf(Now); } }

        string NameOf(Stint s) { return Jobs.All[s.Job].Name(_en) + (s.Of > 1 ? " " + s.No : ""); }

        public int Rgb { get { return Jobs.All[Now.Job].Rgb; } }

        public bool Finished { get { return _state == State.Done; } }

        /// <summary>The job this cursor waits for, or null.</summary>
        public string WaitsFor { get { return _state == State.Waiting ? Jobs.All[_waitsFor].Name(_en) : null; } }

        public double Share
        {
            get
            {
                if (Finished) return 1;
                double part = _cur == null || _state != State.Draw || !(_drawT > 0) ? 0 : _cur.Work.Weight * Math.Min(1, _elapsed / _drawT);
                return Math.Min(1, (_weightDone + part) / _total);
            }
        }

        string LabelText()
        {
            if (_state == State.Done) return Name + (_en ? ": done" : ": xong");
            if (_state == State.Waiting) return Name + (_en ? ": waits for " : ": chờ ") + WaitsFor;
            return Name;
        }

        // ------------------------------------------------------------------ time

        /// <summary>Moves on by dt seconds. The objects it finishes are added to 'finished'.</summary>
        public void Advance(double dt, List<Item> finished, Database src, Sound snd)
        {
            double t = dt;
            while (t > 0 && _state != State.Done)
            {
                if (_state == State.Idle || _state == State.Waiting)
                {
                    while (_stint < _member.Stints.Count && _next >= _member.Stints[_stint].Works.Count) { _stint++; _next = 0; }
                    if (_stint >= _member.Stints.Count) { _state = State.Done; _idle = 0; break; }
                    Stint s = _member.Stints[_stint];
                    _waitsFor = _progress.WaitsFor(s.Job);
                    if (_waitsFor >= 0) { _state = State.Waiting; break; }
                    Take(_items[s.Works[_next++]], src);
                }

                if (_state == State.Travel)
                {
                    double rem = _travelT - _elapsed;
                    if (t < rem)
                    {
                        _elapsed += t;
                        _pos = Geo.Lerp(_from, _cur.Start, Geo.Ease(_elapsed / _travelT));
                        break;
                    }
                    t -= rem;
                    _pos = _cur.Start;
                    _elapsed = 0;
                    _partIdx = 0;
                    _g = 0;
                    _typed = 0;
                    _state = State.Draw;
                }

                if (_state == State.Draw)
                {
                    double rem = _drawT - _elapsed;
                    if (t < rem)
                    {
                        _elapsed += t;
                        Draw(_elapsed / _drawT, snd);
                        break;
                    }
                    t -= rem;
                    _pos = _cur.End;
                    _cur.Parts = null;   // the real object is about to appear
                    _cur.Cum = null;
                    _weightDone += _cur.Work.Weight;
                    _progress.Add(_cur.Work.Job, _cur.Work.Weight);
                    finished.Add(_cur);
                    snd.Click();
                    _cur = null;
                    _state = State.Idle;
                }
            }
            if (_state == State.Done) _idle += dt;
        }

        void Take(Item item, Database src)
        {
            _cur = item;
            double itemT = item.Work.Weight * _unit;
            _travelT = itemT * TravelShare;
            _drawT = itemT - _travelT;
            _animate = _drawT >= 0.04;
            if (_animate)
            {
                try { Strokes.Prepare(src, item, _pos, _styles); }
                catch { item.Parts = null; }
                if (item.Parts == null || item.Parts.Count == 0) _animate = false;
            }
            _from = _pos;
            _elapsed = 0;
            _state = State.Travel;
        }

        void Draw(double f, Sound snd)
        {
            if (!_animate)
            {
                _pos = Geo.Lerp(_cur.Start, _cur.End, f);
                return;
            }
            int k;
            Strokes.Locate(_cur, f, out k, out _g);
            if (k != _partIdx) { _partIdx = k; _typed = 0; }
            Part p = _cur.Parts[k];
            _pos = p.Tip(_g);
            if (!p.IsText) return;
            int n = (int)(_g * p.Text.Length);
            if (n > _typed) { _typed = n; snd.Key(); }
        }

        // ------------------------------------------------------------------ what is on the screen

        // Same size on the screen when the user zooms
        public void SetSize(double size)
        {
            Resize(size);
            if (_arrow == null || !_shown) return;
            _tm.UpdateTransient(_arrow, _vps);
            _tm.UpdateTransient(_label, _vps);
        }

        void Resize(double size)
        {
            _size = size;
            _penW = size * 0.08;
            if (_arrow == null) return;
            Point3d p = _shownAt;
            _arrow.SetPointAt(0, p);
            _arrow.SetPointAt(1, p + new Vector3d(0, -size, 0));
            _arrow.SetPointAt(2, p + new Vector3d(size * 0.7, -size * 0.7, 0));
            _arrow.SetPointAt(3, p + new Vector3d(size * 0.7, -size * 0.7, 0));
            _label.TextHeight = size * 0.5;
            _label.Location = p + new Vector3d(size * 0.85, -size * 0.95, 0);
        }

        // The colour of the job and the name on the label; true when something changed
        bool Paint()
        {
            string text = LabelText();
            if (text == _shownLabel && Rgb == _shownRgb) return false;
            Color c = Ink.Of(Rgb);
            _arrow.Color = c;
            _label.BackgroundFillColor = c;
            _label.Color = Ink.On(Rgb);
            _label.Contents = Ink.Bold(text);
            _shownLabel = text;
            _shownRgb = Rgb;
            return true;
        }

        public void Render()
        {
            ClearStroke();
            bool drawing = _animate && _state == State.Draw && _cur != null && _cur.Parts != null;
            if (!drawing || _doneItem != _cur) ClearDone();
            if (_arrow == null) return;
            if (Finished && _idle > StaysAfter) { Hide(); return; }
            if (!_shown)
            {
                if (_state == State.Idle || _state == State.Waiting) return;
                Show();
            }

            if (drawing)
            {
                _doneItem = _cur;
                // finished strokes: added once, kept until the real object appears
                while (_done.Count < _partIdx)
                {
                    Entity e = MakePart(_cur.Parts[_done.Count], 1.0);
                    if (e != null) _tm.AddTransient(e, TransientDrawingMode.DirectShortTerm, 128, _vps);
                    _done.Add(e);
                }
                // the stroke being drawn: made again at each tick
                _stroke = MakePart(_cur.Parts[_partIdx], _g);
                if (_stroke != null) _tm.AddTransient(_stroke, TransientDrawingMode.DirectShortTerm, 128, _vps);
            }

            bool repaint = Paint();
            Vector3d move = _pos - _shownAt;
            if (!move.IsZeroLength())
            {
                Matrix3d m = Matrix3d.Displacement(move);
                _arrow.TransformBy(m);
                _label.TransformBy(m);
                _shownAt = _pos;
                repaint = true;
            }
            if (!repaint) return;
            _tm.UpdateTransient(_arrow, _vps);
            _tm.UpdateTransient(_label, _vps);
        }

        void Hide()
        {
            foreach (Entity e in new Entity[] { _arrow, _label })
            {
                if (e == null) continue;
                if (_shown) _tm.EraseTransient(e, _vps);
                e.Dispose();
            }
            _arrow = null;
            _label = null;
        }

        public void Dispose()
        {
            ClearStroke();
            ClearDone();
            Hide();
        }

        void ClearStroke()
        {
            if (_stroke == null) return;
            _tm.EraseTransient(_stroke, _vps);
            _stroke.Dispose();
            _stroke = null;
        }

        void ClearDone()
        {
            foreach (Entity e in _done)
            {
                if (e == null) continue;
                _tm.EraseTransient(e, _vps);
                e.Dispose();
            }
            _done.Clear();
            _doneItem = null;
        }

        // Stroke 'p' drawn up to share g (1 = whole)
        Entity MakePart(Part p, double g)
        {
            Entity e;
            if (p.IsText)
            {
                int n = g >= 1 ? p.Text.Length
                               : Math.Min(p.Text.Length, Math.Max(1, (int)Math.Ceiling(g * p.Text.Length)));
                var t = new DBText();
                t.TextStyleId = p.Style;
                t.Height = p.Height;
                t.Rotation = p.Rot;
                t.WidthFactor = p.WidthF;
                t.Oblique = p.Oblique;
                t.Position = p.Pos;
                t.TextString = p.Text.Substring(0, n);
                e = t;
            }
            else
            {
                double d = Math.Min(1, g) * p.Length;
                var pl = new Polyline();
                int k = 0;
                for (int i = 0; i < p.Dist.Length && p.Dist[i] <= d; i++)
                    pl.AddVertexAt(k++, Geo.P2(p.Pts[i]), 0, _penW, _penW);
                if (g < 1) pl.AddVertexAt(k++, Geo.P2(p.PointAt(d)), 0, _penW, _penW);
                if (k < 2) { pl.Dispose(); return null; }
                pl.Elevation = p.Pts[0].Z;
                e = pl;
            }
            e.Color = Ink.Of(Rgb);
            return e;
        }
    }

    internal static class Geo
    {
        public static Point3d Lerp(Point3d a, Point3d b, double f)
        {
            return a + (b - a) * f;
        }

        public static double Ease(double x)   // slow at both ends
        {
            x = Math.Max(0, Math.Min(1, x));
            return x * x * (3 - 2 * x);
        }

        public static Point2d P2(Point3d p)
        {
            return new Point2d(p.X, p.Y);
        }
    }

    // Colours and the text of labels: MText with a font of its own, so nothing is added to the styles of the drawing
    internal static class Ink
    {
        public static Color Of(int rgb) { return Color.FromRgb((byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb); }

        /// <summary>Dark or white, whichever reads better on this colour.</summary>
        public static Color On(int rgb)
        {
            double y = 0.299 * ((rgb >> 16) & 255) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255);
            return y > 160 ? Color.FromRgb(20, 22, 26) : Color.FromRgb(254, 254, 254);
        }

        /// <summary>The colour code inside an MText (blue, green, red).</summary>
        public static string Code(int rgb) { return "\\c" + (((rgb & 255) << 16) | (rgb & 0xFF00) | ((rgb >> 16) & 255)) + ";"; }

        public static string Bold(string s) { return "{\\fArial|b1|i0|c163|p34;\\~" + Escape(s) + "\\~}"; }

        public static string Escape(string s) { return (s ?? "").Replace("\\", "\\\\").Replace("{", "\\{").Replace("}", "\\}"); }
    }
}
