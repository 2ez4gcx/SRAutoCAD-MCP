// SwarmRebuild - the strokes of one object (lines, arcs, text, exploded blocks/dimensions, hatch boundaries).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace AcadMcp.SwarmRebuild
{
    // Mot net cua doi tuong: mot duong (chuoi diem) hoac mot dong chu.
    internal sealed class Part
    {
        public bool IsText;

        // Duong
        public Point3d[] Pts;
        public double[] Dist;
        public double Length;

        // Chu
        public string Text;
        public Point3d Pos;
        public double Height, Rot, WidthF, Oblique;
        public ObjectId Style;     // kieu chu trong ban ve DICH (cung ten voi ban goc)

        public double Weight;      // phan thoi gian cua net nay trong doi tuong

        public Point3d Start { get { return IsText ? Pos : Pts[0]; } }
        public Point3d End { get { return IsText ? TextAt(Text.Length) : Pts[Pts.Length - 1]; } }

        double CharW { get { return Height * WidthF * 0.85; } }

        public Point3d TextAt(double chars)
        {
            return Pos + new Vector3d(Math.Cos(Rot), Math.Sin(Rot), 0) * (chars * CharW);
        }

        // Vi tri ngoi but khi net da ve duoc ty le g (0..1)
        public Point3d Tip(double g)
        {
            return IsText ? TextAt(g * Text.Length) : PointAt(g * Length);
        }

        public Point3d PointAt(double d)
        {
            if (d <= Dist[0]) return Pts[0];
            for (int i = 1; i < Dist.Length; i++)
            {
                if (d <= Dist[i])
                {
                    double seg = Dist[i] - Dist[i - 1];
                    double u = seg > 0 ? (d - Dist[i - 1]) / seg : 0;
                    return Pts[i - 1] + (Pts[i] - Pts[i - 1]) * u;
                }
            }
            return Pts[Pts.Length - 1];
        }

        // Ve nguoc chieu (but dang o gan dau cuoi hon)
        public void Reverse()
        {
            if (IsText) return;
            Array.Reverse(Pts);
            var d = new double[Dist.Length];
            for (int i = 0; i < Dist.Length; i++) d[i] = Length - Dist[Dist.Length - 1 - i];
            Dist = d;
        }
    }

    // Kieu chu cua ban ve nguon -> kieu chu cung ten trong ban ve dich
    // (SyncStyles da chep cac kieu chu sang truoc).
    internal sealed class StyleMap
    {
        readonly Dictionary<string, ObjectId> _dest = new Dictionary<string, ObjectId>(StringComparer.OrdinalIgnoreCase);
        readonly Dictionary<ObjectId, ObjectId> _cache = new Dictionary<ObjectId, ObjectId>();
        readonly ObjectId _fallback;

        public StyleMap(Database dest)
        {
            _fallback = dest.Textstyle;
            using (Transaction tr = dest.TransactionManager.StartOpenCloseTransaction())
            {
                var table = (TextStyleTable)tr.GetObject(dest.TextStyleTableId, OpenMode.ForRead);
                foreach (ObjectId id in table)
                {
                    var r = tr.GetObject(id, OpenMode.ForRead) as TextStyleTableRecord;
                    if (r != null && !string.IsNullOrEmpty(r.Name)) _dest[r.Name] = id;
                }
                tr.Commit();
            }
        }

        public ObjectId Map(Transaction srcTr, ObjectId srcStyle)
        {
            ObjectId result;
            if (_cache.TryGetValue(srcStyle, out result)) return result;
            result = _fallback;
            try
            {
                var r = srcTr.GetObject(srcStyle, OpenMode.ForRead) as TextStyleTableRecord;
                ObjectId found;
                if (r != null && _dest.TryGetValue(r.Name, out found)) result = found;
            }
            catch { /* kieu chu la: dung kieu hien hanh */ }
            _cache[srcStyle] = result;
            return result;
        }
    }

    // Tach mot doi tuong cua ban ve nguon thanh cac net de "ve tay":
    // duong/cung/polyline -> chuoi diem; chu -> go tung ky tu;
    // block, kich thuoc, MText, multileader, bang -> pha ra (Explode) roi lam tung phan;
    // hatch -> ve theo duong bien (phan to dac hien ra khi doi tuong that duoc chep sang).
    internal static class Strokes
    {
        const int MaxParts = 300;      // qua so nay thi phan con lai hien ra cung doi tuong that
        const int MaxDepth = 6;        // block long nhau
        const int CurveSamples = 48;
        const int ArcSamples = 12;     // moi doan cong cua polyline

        sealed class Ctx
        {
            public Transaction Tr;
            public StyleMap Styles;
            public List<Part> Parts = new List<Part>();
            readonly Dictionary<ObjectId, bool> _hidden = new Dictionary<ObjectId, bool>();

            public bool LayerHidden(ObjectId layerId)
            {
                bool h;
                if (_hidden.TryGetValue(layerId, out h)) return h;
                h = false;
                try
                {
                    var ltr = Tr.GetObject(layerId, OpenMode.ForRead) as LayerTableRecord;
                    if (ltr != null) h = ltr.IsOff || ltr.IsFrozen;
                }
                catch { }
                _hidden[layerId] = h;
                return h;
            }
        }

        // Dung cac net cho 'it', xep thu tu but di gan nhat tinh tu 'from'.
        public static void Prepare(Database src, Item it, Point3d from, StyleMap styles)
        {
            var c = new Ctx { Styles = styles };
            try
            {
                using (Transaction tr = src.TransactionManager.StartOpenCloseTransaction())
                {
                    c.Tr = tr;
                    var ent = tr.GetObject(it.Id, OpenMode.ForRead) as Entity;
                    if (ent != null) Add(ent, c, 0);
                    tr.Commit();
                }
            }
            catch { /* giu nhung net da lay duoc */ }

            List<Part> parts = c.Parts;
            if (parts.Count == 0)
            {
                it.Parts = null;
                it.Cum = null;
                return;
            }

            // Hinh truoc, chu sau (nhu nguoi ve: ke duong roi moi ghi chu)
            var paths = new List<Part>();
            var texts = new List<Part>();
            foreach (Part p in parts) (p.IsText ? texts : paths).Add(p);
            var ordered = Order(paths, from);
            ordered.AddRange(Order(texts, ordered.Count > 0 ? ordered[ordered.Count - 1].End : from));

            // Ty le thoi gian: theo do dai net, cong mot chut "nhac but" de net nho cung kip hien
            double total = 0;
            foreach (Part p in ordered) total += p.Weight;
            double lift = ordered.Count > 0 ? 0.15 * total / ordered.Count : 0;
            double sum = 0;
            foreach (Part p in ordered) sum += p.Weight + lift;
            if (sum <= 0) sum = 1;

            var cum = new double[ordered.Count + 1];
            for (int i = 0; i < ordered.Count; i++) cum[i + 1] = cum[i] + (ordered[i].Weight + lift) / sum;
            cum[ordered.Count] = 1.0;

            it.Parts = ordered;
            it.Cum = cum;
            it.Start = ordered[0].Start;
            it.End = ordered[ordered.Count - 1].End;
        }

        // Net thu k va ty le g trong net do, ung voi ty le f cua ca doi tuong
        public static void Locate(Item it, double f, out int k, out double g)
        {
            double[] cum = it.Cum;
            int n = it.Parts.Count;
            int lo = 0, hi = n - 1;
            while (lo < hi)
            {
                int mid = (lo + hi + 1) / 2;
                if (cum[mid] <= f) lo = mid; else hi = mid - 1;
            }
            k = lo;
            double span = cum[k + 1] - cum[k];
            g = span > 0 ? Math.Max(0, Math.Min(1, (f - cum[k]) / span)) : 1;
        }

        // ---------------------------------------------------------------

        static void Add(Entity e, Ctx c, int depth)
        {
            if (c.Parts.Count >= MaxParts) return;
            if (depth > 0 && (!e.Visible || c.LayerHidden(e.LayerId))) return;

            var ad = e as AttributeDefinition;
            if (ad != null)
            {
                // Trong block: dinh nghia thuoc tinh khong hien. Ngoai Model: hien Tag.
                if (depth == 0 && !ad.Invisible) AddText(c, ad, ad.Tag);
                return;
            }

            var tx = e as DBText;
            if (tx != null)
            {
                var ar = tx as AttributeReference;
                if (ar != null && ar.Invisible) return;
                AddText(c, tx, tx.TextString);
                return;
            }

            var h = e as Hatch;
            if (h != null)
            {
                AddHatch(c, h);
                return;
            }

            var cv = e as Curve;
            if (cv != null && !(cv is Xline) && !(cv is Ray))
            {
                if (AddCurve(c, cv)) return;
                // khong lay mau duoc -> thu pha ra ben duoi
            }

            if (e is DBPoint) return;   // diem goc kich thuoc (defpoints)

            var so = e as Solid;
            if (so != null)
            {
                AddPath(c, new[] { so.GetPointAt(0), so.GetPointAt(1), so.GetPointAt(3), so.GetPointAt(2), so.GetPointAt(0) });
                return;
            }
            var trc = e as Trace;
            if (trc != null)
            {
                AddPath(c, new[] { trc.GetPointAt(0), trc.GetPointAt(1), trc.GetPointAt(3), trc.GetPointAt(2), trc.GetPointAt(0) });
                return;
            }
            var fa = e as Face;
            if (fa != null)
            {
                AddPath(c, new[] { fa.GetVertexAt(0), fa.GetVertexAt(1), fa.GetVertexAt(2), fa.GetVertexAt(3), fa.GetVertexAt(0) });
                return;
            }

            // Block, kich thuoc, MText, multileader, bang...: pha ra roi lam tung phan
            var br = e as BlockReference;
            if (br != null && depth == 0) AddAttributes(c, br);

            if (depth >= MaxDepth)
            {
                AddBox(c, e);
                return;
            }

            var coll = new DBObjectCollection();
            try { e.Explode(coll); } catch { }
            if (coll.Count == 0)
            {
                if (br == null) AddBox(c, e);   // khong pha duoc (anh, OLE...): ve khung bao
                return;
            }
            foreach (DBObject o in coll)
            {
                var child = o as Entity;
                if (child != null)
                {
                    try { Add(child, c, depth + 1); } catch { }
                }
                o.Dispose();
            }
        }

        static void AddAttributes(Ctx c, BlockReference br)
        {
            AttributeCollection atts;
            try { atts = br.AttributeCollection; } catch { return; }
            foreach (ObjectId id in atts)
            {
                if (c.Parts.Count >= MaxParts) return;
                try
                {
                    var ar = c.Tr.GetObject(id, OpenMode.ForRead) as AttributeReference;
                    if (ar == null || ar.Invisible || !ar.Visible || c.LayerHidden(ar.LayerId)) continue;
                    AddText(c, ar, ar.TextString);
                }
                catch { }
            }
        }

        static void AddText(Ctx c, DBText t, string s)
        {
            if (string.IsNullOrWhiteSpace(s)) return;
            s = s.TrimEnd();
            double h = t.Height;
            if (!(h > 0)) return;

            double wf = t.WidthFactor > 1e-6 ? t.WidthFactor : 1.0;
            double rot = t.Rotation;
            Point3d pos = t.Position;   // diem goc trai duong chan chu (da tinh theo kieu can le)

            // Chu "Align"/"Fit": dan giua hai diem -> uoc lai do rong
            if (t.Justify == AttachmentPoint.BaseAlign || t.Justify == AttachmentPoint.BaseFit)
            {
                Vector3d v = t.AlignmentPoint - t.Position;
                if (v.Length > 1e-9)
                {
                    rot = Math.Atan2(v.Y, v.X);
                    wf = Math.Max(0.1, v.Length / (s.Length * h * 0.85));
                }
            }

            var p = new Part
            {
                IsText = true,
                Text = s,
                Pos = pos,
                Height = h,
                Rot = rot,
                WidthF = wf,
                Oblique = t.Oblique,
                Style = c.Styles.Map(c.Tr, t.TextStyleId)
            };
            p.Weight = s.Length * h * wf * 0.85 * 1.6;   // go chu cham hon ke duong mot chut
            c.Parts.Add(p);
        }

        // Lay mau diem doc duong cong. Tra ve false neu khong lay duoc (de thu Explode).
        static bool AddCurve(Ctx c, Curve cv)
        {
            double len;
            try
            {
                len = cv.GetDistanceAtParameter(cv.EndParam) - cv.GetDistanceAtParameter(cv.StartParam);
            }
            catch { return false; }
            if (double.IsNaN(len) || double.IsInfinity(len)) return false;
            if (len <= 1e-9) return true;   // dai bang 0: khong co gi de ve

            var pts = new List<Point3d>();
            try
            {
                if (cv is Line)
                {
                    pts.Add(cv.StartPoint);
                    pts.Add(cv.EndPoint);
                }
                else
                {
                    var ds = new List<double>();
                    for (int i = 0; i <= CurveSamples; i++) ds.Add(len * i / CurveSamples);

                    var pl = cv as Polyline;
                    if (pl != null)
                    {
                        // dinh polyline de goc khong bi bo tron, them diem tren cac doan cong
                        int segs = (int)Math.Round(pl.EndParam);
                        for (int i = 0; i <= segs; i++)
                        {
                            try { ds.Add(pl.GetDistanceAtParameter(i)); } catch { }
                            if (i < segs && Math.Abs(pl.GetBulgeAt(i)) > 1e-9)
                            {
                                for (int j = 1; j < ArcSamples; j++)
                                {
                                    try { ds.Add(pl.GetDistanceAtParameter(i + (double)j / ArcSamples)); } catch { }
                                }
                            }
                        }
                    }
                    ds.Sort();

                    foreach (double raw in ds)
                    {
                        double d = Math.Max(0, Math.Min(raw, len));
                        try
                        {
                            if (d <= 0) pts.Add(cv.StartPoint);
                            else if (d >= len) pts.Add(cv.EndPoint);
                            else pts.Add(cv.GetPointAtDist(d));
                        }
                        catch { }
                    }
                }
            }
            catch { return false; }

            return AddPath(c, pts);
        }

        // Hatch: ve theo tung vong bien
        static void AddHatch(Ctx c, Hatch h)
        {
            int n;
            Matrix3d toWorld;
            double z;
            try
            {
                n = h.NumberOfLoops;
                toWorld = Matrix3d.PlaneToWorld(h.Normal);
                z = h.Elevation;
            }
            catch
            {
                AddBox(c, h);
                return;
            }

            for (int i = 0; i < n && c.Parts.Count < MaxParts; i++)
            {
                var pts2 = new List<Point2d>();
                try
                {
                    HatchLoop loop = h.GetLoopAt(i);
                    if (loop.IsPolyline)
                    {
                        BulgeVertexCollection bv = loop.Polyline;
                        int m = bv.Count;
                        for (int k = 0; k < m; k++)
                        {
                            Point2d a = bv[k].Vertex;
                            Point2d b = bv[(k + 1) % m].Vertex;
                            AddBulgeSegment(pts2, a, b, bv[k].Bulge);
                        }
                        if (m > 0) pts2.Add(bv[0].Vertex);
                    }
                    else
                    {
                        foreach (Curve2d c2 in loop.Curves) AddCurve2d(pts2, c2);
                    }
                }
                catch { continue; }

                var pts3 = new List<Point3d>(pts2.Count);
                foreach (Point2d p in pts2) pts3.Add(new Point3d(p.X, p.Y, z).TransformBy(toWorld));
                AddPath(c, pts3);
            }
        }

        // Them diem a va cac diem giua cung (khong them b)
        static void AddBulgeSegment(List<Point2d> pts, Point2d a, Point2d b, double bulge)
        {
            pts.Add(a);
            if (Math.Abs(bulge) < 1e-9) return;
            Vector2d chord = b - a;
            double cl = chord.Length;
            if (cl < 1e-12) return;

            double ang = 4 * Math.Atan(bulge);            // goc o tam, duong = nguoc chieu kim dong ho
            Vector2d left = new Vector2d(-chord.Y, chord.X) / cl;
            Point2d mid = a + chord * 0.5;
            double hOff = (cl / 2) / Math.Tan(ang / 2);   // tam nam ben trai day cung neu > 0
            Point2d center = mid + left * hOff;
            double r = (a - center).Length;
            double a0 = Math.Atan2(a.Y - center.Y, a.X - center.X);
            for (int j = 1; j < ArcSamples; j++)
            {
                double t = a0 + ang * j / ArcSamples;
                pts.Add(new Point2d(center.X + r * Math.Cos(t), center.Y + r * Math.Sin(t)));
            }
        }

        static void AddCurve2d(List<Point2d> pts, Curve2d c2)
        {
            var ls = c2 as LineSegment2d;
            if (ls != null)
            {
                pts.Add(ls.StartPoint);
                pts.Add(ls.EndPoint);
                return;
            }
            Interval iv = c2.GetInterval();
            double lo = iv.LowerBound, hi = iv.UpperBound;
            if (double.IsInfinity(lo) || double.IsInfinity(hi) || hi <= lo) return;
            const int N = 32;
            for (int j = 0; j <= N; j++) pts.Add(c2.EvaluatePoint(lo + (hi - lo) * j / N));
        }

        // Doi tuong khong tach duoc: ve khung bao (net lien, mot vong)
        static void AddBox(Ctx c, Entity e)
        {
            Extents3d ext;
            try { ext = e.GeometricExtents; } catch { return; }
            Point3d a = ext.MinPoint, b = ext.MaxPoint;
            AddPath(c, new[]
            {
                new Point3d(a.X, a.Y, a.Z), new Point3d(b.X, a.Y, a.Z),
                new Point3d(b.X, b.Y, a.Z), new Point3d(a.X, b.Y, a.Z), new Point3d(a.X, a.Y, a.Z)
            });
        }

        static bool AddPath(Ctx c, IList<Point3d> raw)
        {
            var pts = new List<Point3d>(raw.Count);
            var dist = new List<double>(raw.Count);
            double acc = 0;
            foreach (Point3d p in raw)
            {
                if (pts.Count == 0)
                {
                    pts.Add(p);
                    dist.Add(0);
                    continue;
                }
                double s = p.DistanceTo(pts[pts.Count - 1]);
                if (!(s > 1e-9)) continue;
                acc += s;
                pts.Add(p);
                dist.Add(acc);
            }
            if (pts.Count < 2) return pts.Count > 0;   // mot diem: coi nhu da xu ly
            c.Parts.Add(new Part { Pts = pts.ToArray(), Dist = dist.ToArray(), Length = acc, Weight = acc });
            return true;
        }

        // But di toi net gan nhat; duong co the ve tu dau nao gan hon
        static List<Part> Order(List<Part> src, Point3d from)
        {
            var rest = new List<Part>(src);
            var result = new List<Part>(src.Count);
            Point3d cur = from;
            while (rest.Count > 0)
            {
                int bi = 0;
                bool rev = false;
                double bd = double.MaxValue;
                for (int i = 0; i < rest.Count; i++)
                {
                    double d = Dist2(rest[i].Start, cur);
                    if (d < bd) { bd = d; bi = i; rev = false; }
                    if (!rest[i].IsText)
                    {
                        d = Dist2(rest[i].End, cur);
                        if (d < bd) { bd = d; bi = i; rev = true; }
                    }
                }
                Part p = rest[bi];
                if (rev) p.Reverse();
                result.Add(p);
                cur = p.End;
                rest[bi] = rest[rest.Count - 1];
                rest.RemoveAt(rest.Count - 1);
            }
            return result;
        }

        static double Dist2(Point3d a, Point3d b)
        {
            double dx = a.X - b.X, dy = a.Y - b.Y;
            return dx * dx + dy * dy;
        }
    }

    internal static class Txt
    {
        // Nhan tren con tro dung font txt.shx, khong co dau tieng Viet: bo dau cho de doc.
        // "Kích thước" -> "Kich thuoc"
        public static string Ascii(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            string d = s.Replace('đ', 'd').Replace('Đ', 'D').Normalize(NormalizationForm.FormD);
            var sb = new StringBuilder(d.Length);
            foreach (char ch in d)
            {
                if (CharUnicodeInfo.GetUnicodeCategory(ch) == UnicodeCategory.NonSpacingMark) continue;
                sb.Append(ch < 128 ? ch : '?');
            }
            return sb.ToString();
        }
    }
}
