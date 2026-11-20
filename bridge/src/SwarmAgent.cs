// SwarmRebuild - one cursor: goes to an object, draws its strokes as transient graphics, hands it to the Player.
using System;
using System.Collections.Generic;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using TransientManager = Autodesk.AutoCAD.GraphicsInterface.TransientManager;
using TransientDrawingMode = Autodesk.AutoCAD.GraphicsInterface.TransientDrawingMode;

namespace AcadMcp.SwarmRebuild
{
    // Mot "con tro": di toi doi tuong, ve tung net cua no bang net tam (transient),
    // xong thi giao lai cho Player chep doi tuong that.
    internal sealed class Agent : IDisposable
    {
        enum State { Idle, Travel, Draw }

        readonly List<Item>[] _queues;
        readonly int _color;
        readonly double _unit;            // giay cho moi don vi "do kho" cua doi tuong
        readonly StyleMap _styles;
        readonly TransientManager _tm;
        readonly IntegerCollection _vps;

        double _size, _penW;
        State _state = State.Idle;
        int _phase = -1, _next;
        Item _cur;
        double _elapsed, _travelT, _drawT, _g;
        bool _animate;                    // false = qua nhanh de dien, chi hien ngay
        int _partIdx, _typed;
        Point3d _pos, _from, _shownAt;
        string _labelText = "", _shownLabel = "";

        Solid _arrow;
        DBText _label;
        Entity _stroke;                          // net dang ve do
        readonly List<Entity> _done = new List<Entity>();   // cac net da ve xong cua doi tuong hien tai
        Item _doneItem;

        public Agent(List<Item>[] queues, int color, Point3d start, double size, double unit,
                     ObjectId labelStyle, StyleMap styles, TransientManager tm, IntegerCollection vps)
        {
            _queues = queues;
            _color = color;
            _unit = unit;
            _styles = styles;
            _tm = tm;
            _vps = vps;
            _pos = _shownAt = start;

            // Mui ten dac + nhan ten layer
            _arrow = new Solid(start, start, start);
            _arrow.ColorIndex = color;

            _label = new DBText();
            _label.TextStyleId = labelStyle;
            _label.TextString = " ";
            _label.ColorIndex = color;

            Resize(size);
            _tm.AddTransient(_arrow, TransientDrawingMode.DirectTopmost, 128, _vps);
            _tm.AddTransient(_label, TransientDrawingMode.DirectTopmost, 128, _vps);
        }

        // Doi co con tro (giu co co dinh tren man hinh khi zoom)
        public void SetSize(double size)
        {
            Resize(size);
            _tm.UpdateTransient(_arrow, _vps);
            _tm.UpdateTransient(_label, _vps);
        }

        void Resize(double size)
        {
            _size = size;
            _penW = size * 0.08;
            Point3d p = _shownAt;
            _arrow.SetPointAt(0, p);
            _arrow.SetPointAt(1, p + new Vector3d(0, -size, 0));
            _arrow.SetPointAt(2, p + new Vector3d(size * 0.7, -size * 0.7, 0));
            _arrow.SetPointAt(3, p + new Vector3d(size * 0.7, -size * 0.7, 0));
            _label.Height = size * 0.5;
            _label.Position = p + new Vector3d(size * 0.8, -size * 1.3, 0);
        }

        // Tien thoi gian dt giay. Doi tuong ve xong duoc them vao 'finished'.
        public void Advance(double dt, int phase, List<Item> finished, Database src, Sound snd)
        {
            if (phase != _phase) { _phase = phase; _next = 0; }
            List<Item> q = phase < _queues.Length ? _queues[phase] : null;

            double t = dt;
            while (t > 0)
            {
                if (_state == State.Idle)
                {
                    if (q == null || _next >= q.Count) break;
                    _cur = q[_next++];
                    _labelText = Txt.Ascii(_cur.Layer);
                    double itemT = _cur.Weight * _unit;
                    _travelT = itemT * 0.3;
                    _drawT = itemT * 0.7;
                    _animate = _drawT >= 0.04;
                    if (_animate)
                    {
                        try { Strokes.Prepare(src, _cur, _pos, _styles); }
                        catch { _cur.Parts = null; }
                        if (_cur.Parts == null || _cur.Parts.Count == 0) _animate = false;
                    }
                    _from = _pos;
                    _elapsed = 0;
                    _state = State.Travel;
                }

                if (_state == State.Travel)
                {
                    double rem = _travelT - _elapsed;
                    if (t < rem)
                    {
                        _elapsed += t;
                        t = 0;
                        _pos = Geo.Lerp(_from, _cur.Start, Geo.Ease(_elapsed / _travelT));
                    }
                    else
                    {
                        t -= rem;
                        _pos = _cur.Start;
                        _elapsed = 0;
                        _partIdx = 0;
                        _g = 0;
                        _typed = 0;
                        _state = State.Draw;
                    }
                }

                if (_state == State.Draw)
                {
                    double rem = _drawT - _elapsed;
                    if (t < rem)
                    {
                        _elapsed += t;
                        t = 0;
                        double f = _elapsed / _drawT;
                        if (_animate)
                        {
                            int k;
                            Strokes.Locate(_cur, f, out k, out _g);
                            if (k != _partIdx) { _partIdx = k; _typed = 0; }
                            Part p = _cur.Parts[k];
                            _pos = p.Tip(_g);
                            if (p.IsText)
                            {
                                int nChars = (int)(_g * p.Text.Length);
                                if (nChars > _typed) { _typed = nChars; snd.Key(); }
                            }
                        }
                        else
                        {
                            _pos = Geo.Lerp(_cur.Start, _cur.End, f);
                        }
                    }
                    else
                    {
                        t -= rem;
                        _pos = _cur.End;
                        _cur.Parts = null;   // giai phong, doi tuong that sap hien
                        _cur.Cum = null;
                        finished.Add(_cur);
                        snd.Click();
                        _cur = null;
                        _state = State.Idle;
                    }
                }
            }
        }

        public bool IsIdle(int phase)
        {
            if (_state != State.Idle) return false;
            if (phase >= _queues.Length) return true;
            if (_phase != phase) return _queues[phase].Count == 0;
            return _next >= _queues[phase].Count;
        }

        // Cap nhat do hoa tam: cac net cua doi tuong dang ve + con tro + nhan
        public void Render()
        {
            ClearStroke();
            bool drawing = _animate && _state == State.Draw && _cur != null && _cur.Parts != null;
            if (!drawing || _doneItem != _cur) ClearDone();

            if (drawing)
            {
                _doneItem = _cur;
                // Net da xong: them mot lan, giu den khi doi tuong that hien ra
                while (_done.Count < _partIdx)
                {
                    Entity e = MakePart(_cur.Parts[_done.Count], 1.0);
                    if (e != null) _tm.AddTransient(e, TransientDrawingMode.DirectShortTerm, 128, _vps);
                    _done.Add(e);
                }
                // Net dang ve: dung lai moi nhip
                _stroke = MakePart(_cur.Parts[_partIdx], _g);
                if (_stroke != null) _tm.AddTransient(_stroke, TransientDrawingMode.DirectShortTerm, 128, _vps);
            }

            bool labelChanged = false;
            Vector3d move = _pos - _shownAt;
            if (!move.IsZeroLength())
            {
                Matrix3d m = Matrix3d.Displacement(move);
                _arrow.TransformBy(m);
                _label.TransformBy(m);
                _shownAt = _pos;
                _tm.UpdateTransient(_arrow, _vps);
                labelChanged = true;
            }
            if (_labelText != _shownLabel)
            {
                _label.TextString = _labelText.Length > 0 ? _labelText : " ";
                _shownLabel = _labelText;
                labelChanged = true;
            }
            if (labelChanged) _tm.UpdateTransient(_label, _vps);
        }

        // Nhung doi tuong chua ve xong (khi dung giua chung)
        public void CollectUnfinished(List<Item> into)
        {
            if (_cur != null) into.Add(_cur);
            for (int p = Math.Max(_phase, 0); p < _queues.Length; p++)
            {
                int from = (p == _phase) ? _next : 0;
                for (int i = from; i < _queues[p].Count; i++) into.Add(_queues[p][i]);
            }
            _cur = null;
            _state = State.Idle;
        }

        public void Dispose()
        {
            ClearStroke();
            ClearDone();
            if (_arrow != null) { _tm.EraseTransient(_arrow, _vps); _arrow.Dispose(); _arrow = null; }
            if (_label != null) { _tm.EraseTransient(_label, _vps); _label.Dispose(); _label = null; }
        }

        // ---------------------------------------------------------------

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

        // Ve net 'p' toi ty le g (1 = ca net)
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
            e.ColorIndex = _color;
            return e;
        }
    }

    internal static class Geo
    {
        public static Point3d Lerp(Point3d a, Point3d b, double f)
        {
            return a + (b - a) * f;
        }

        public static double Ease(double x)   // cham dau, cham cuoi
        {
            x = Math.Max(0, Math.Min(1, x));
            return x * x * (3 - 2 * x);
        }

        public static Point2d P2(Point3d p)
        {
            return new Point2d(p.X, p.Y);
        }
    }
}
