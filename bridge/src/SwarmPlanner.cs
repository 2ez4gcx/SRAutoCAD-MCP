// SwarmRebuild - scan and split the work: read the source model, give each object a "weight" (how long it takes to
// draw), split the objects into three phases (grids, main work, dimensions/text) and share each phase evenly between
// the cursors, area by area, each cursor going to the nearest next object.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace AcadMcp.SwarmRebuild
{
    // One object of the source drawing, with what the animation needs
    internal sealed class Item
    {
        public ObjectId Id;          // id in the source database
        public string Layer;
        public int Phase;            // 0 = grids, 1 = main work, 2 = dimensions/text
        public bool IsHatch;
        public Extents3d Ext;
        public Point3d Start, End;   // the cursor goes to Start and ends at End
        public double Weight = 1;    // drawing time is proportional to it

        // Strokes of the object (made when a cursor takes the object, dropped when it is drawn)
        public List<Part> Parts;
        public double[] Cum;         // cumulated time mark of each stroke, 0..1
    }

    internal sealed class Plan
    {
        public const int PhaseCount = 3;
        public List<Item>[][] Queues;                              // [cursor][phase]
        public ObjectIdCollection Rest = new ObjectIdCollection(); // copied silently at the end
        public int Total, AgentCount;
        public int[] PhaseCounts = new int[PhaseCount];
        public double Unit;                                         // seconds per unit of Weight
        public Extents3d Extents;
        public bool HasExtents;
    }

    internal static class Planner
    {
        // Compared with the layer name without accents, upper case, without separators.
        static readonly string[] FirstKeys = { "AXIS", "GRID", "TRUC" };
        static readonly string[] LastKeys = { "DIM", "TEXT", "ANNO", "KICHTHUOC", "GHICHU" };

        const int NearestLimit = 4000; // above this a simple sort is used (speed)
        const double MaxWeight = 7;    // the most complex object takes 7 times as long as a line

        static bool Intersects(Extents3d a, Extents3d w)
        {
            return a.MinPoint.X <= w.MaxPoint.X && a.MaxPoint.X >= w.MinPoint.X &&
                   a.MinPoint.Y <= w.MaxPoint.Y && a.MaxPoint.Y >= w.MinPoint.Y;
        }

        // "Scan": the whole model space of the source drawing (or what crosses the window)
        public static List<Item> Collect(Database src, Plan plan, Extents3d? window)
        {
            var items = new List<Item>();
            var layerShown = new Dictionary<ObjectId, bool>();
            var blockSize = new Dictionary<ObjectId, int>();

            using (Transaction tr = src.TransactionManager.StartTransaction())
            {
                var bt = (BlockTable)tr.GetObject(src.BlockTableId, OpenMode.ForRead);
                var ms = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForRead);

                foreach (ObjectId id in ms)
                {
                    var ent = tr.GetObject(id, OpenMode.ForRead) as Entity;
                    if (ent == null) continue;

                    Extents3d ext;
                    bool hasExt;
                    try { ext = ent.GeometricExtents; hasExt = true; }
                    catch { ext = new Extents3d(); hasExt = false; }

                    if (window.HasValue && (!hasExt || !Intersects(ext, window.Value))) continue;

                    // Hidden or infinite objects: still copied, silently at the end
                    if (!hasExt || !IsShown(tr, ent, layerShown) || ent is Xline || ent is Ray)
                    {
                        plan.Rest.Add(id);
                        continue;
                    }

                    var it = new Item
                    {
                        Id = id,
                        Layer = ent.Layer,
                        IsHatch = ent is Hatch,
                        Ext = ext,
                        Start = ext.MinPoint,
                        End = ext.MaxPoint
                    };

                    // Rough start/end to split the work; the exact ones are taken when drawing
                    var cv = ent as Curve;
                    var tx = ent as DBText;
                    if (cv != null)
                    {
                        try { it.Start = cv.StartPoint; it.End = cv.EndPoint; } catch { }
                    }
                    else if (tx != null)
                    {
                        it.Start = tx.Position;
                        it.End = new Point3d(ext.MaxPoint.X, ext.MinPoint.Y, ext.MinPoint.Z);
                    }

                    try { it.Weight = Math.Max(1, Math.Min(MaxWeight, WeightOf(tr, ent, blockSize))); }
                    catch { it.Weight = 1.5; }

                    it.Phase = PhaseOf(it.Layer);

                    if (plan.HasExtents) plan.Extents.AddExtents(ext);
                    else { plan.Extents = ext; plan.HasExtents = true; }

                    items.Add(it);
                }
                tr.Commit();
            }
            return items;
        }

        // Weight: a line = 1; long text, blocks with many strokes, tables... take longer.
        static double WeightOf(Transaction tr, Entity e, Dictionary<ObjectId, int> blockSize)
        {
            if (e is Line) return 1;
            var pl = e as Polyline;
            if (pl != null) return 1 + Math.Min(2.0, pl.NumberOfVertices / 15.0);
            if (e is Curve) return 1.2;

            if (e is AttributeDefinition) return 1.2;
            var tx = e as DBText;
            if (tx != null) return 1 + Math.Min(3.0, (tx.TextString ?? "").Length / 12.0);

            var mt = e as MText;
            if (mt != null)
            {
                string s = "";
                try { s = mt.Text ?? ""; } catch { }
                return 1.5 + Math.Min(4.5, s.Length / 20.0);
            }

            var h = e as Hatch;
            if (h != null) return 1.5 + Math.Min(2.5, h.NumberOfLoops * 0.5);

            var tb = e as Table;   // a Table is a BlockReference too: first
            if (tb != null) return 1.5 + Math.Min(5.5, tb.Rows.Count * tb.Columns.Count / 8.0);

            var br = e as BlockReference;
            if (br != null)
            {
                int n = BlockSize(tr, br.BlockTableRecord, blockSize, 0);
                return 1 + Math.Min(5.0, Math.Sqrt(n) * 0.6) + Math.Min(1.5, br.AttributeCollection.Count * 0.3);
            }

            if (e is Dimension || e is MLeader) return 2.5;
            return 1.5;
        }

        // Number of objects in a block definition (nested blocks included)
        static int BlockSize(Transaction tr, ObjectId btrId, Dictionary<ObjectId, int> cache, int depth)
        {
            int n;
            if (cache.TryGetValue(btrId, out n)) return n;
            n = 0;
            var btr = tr.GetObject(btrId, OpenMode.ForRead) as BlockTableRecord;
            if (btr != null)
            {
                var brClass = Autodesk.AutoCAD.Runtime.RXObject.GetClass(typeof(BlockReference));
                foreach (ObjectId id in btr)
                {
                    n++;
                    if (n > 2000) break;
                    if (depth < 4 && id.ObjectClass.IsDerivedFrom(brClass))
                    {
                        var inner = tr.GetObject(id, OpenMode.ForRead) as BlockReference;
                        if (inner != null) n += BlockSize(tr, inner.BlockTableRecord, cache, depth + 1);
                    }
                }
            }
            cache[btrId] = n;
            return n;
        }

        // "Split the work": in each phase the total weight is shared evenly between the cursors; a large layer is cut
        // by area (sorted by X) so that each cursor works on one area.
        public static void Assign(List<Item> items, Plan plan, Point3d[] starts, double seconds)
        {
            int n = starts.Length;
            plan.AgentCount = n;
            plan.Total = items.Count;
            plan.Queues = new List<Item>[n][];
            for (int a = 0; a < n; a++)
            {
                plan.Queues[a] = new List<Item>[Plan.PhaseCount];
                for (int p = 0; p < Plan.PhaseCount; p++) plan.Queues[a][p] = new List<Item>();
            }

            var pos = (Point3d[])starts.Clone();
            double load = 0; // load of the busiest cursor, summed over the phases

            for (int p = 0; p < Plan.PhaseCount; p++)
            {
                List<Item> phaseItems = items.Where(i => i.Phase == p).ToList();
                plan.PhaseCounts[p] = phaseItems.Count;
                if (phaseItems.Count == 0) continue;

                double target = phaseItems.Sum(i => i.Weight) / n;
                var buckets = new List<Item>[n];
                var bw = new double[n];
                for (int a = 0; a < n; a++) buckets[a] = new List<Item>();

                var groups = phaseItems
                    .GroupBy(i => i.Layer, StringComparer.OrdinalIgnoreCase)
                    .OrderByDescending(g => g.Sum(i => i.Weight));

                foreach (var g in groups)
                {
                    List<Item> rest = g.OrderBy(i => i.Start.X).ThenBy(i => i.Start.Y).ToList();
                    int k = 0;
                    while (k < rest.Count)
                    {
                        int best = 0;
                        for (int a = 1; a < n; a++)
                            if (bw[a] < bw[best]) best = a;
                        // a run of neighbours (same area) until the share is full
                        do
                        {
                            buckets[best].Add(rest[k]);
                            bw[best] += rest[k].Weight;
                            k++;
                        }
                        while (k < rest.Count && bw[best] + rest[k].Weight <= target + 1e-9);
                    }
                }

                double maxLoad = 0;
                for (int a = 0; a < n; a++)
                {
                    List<Item> ordered = NearestOrder(buckets[a], pos[a]);
                    plan.Queues[a][p] = ordered;
                    if (ordered.Count > 0) pos[a] = ordered[ordered.Count - 1].End;
                    maxLoad = Math.Max(maxLoad, bw[a]);
                }
                load += maxLoad;
            }

            // Seconds per unit of weight so that the run takes about 'seconds' (at most 1.5 s for a line)
            plan.Unit = Math.Max(1e-4, Math.Min(1.5, seconds / Math.Max(1.0, load)));
        }

        // Copies the text and dimension styles first (replacing those of the same name in the target) so that texts and
        // dimensions look like the original, even when the target already has a style of that name (e.g. "Standard").
        public static void SyncStyles(Database src, Database dest)
        {
            CopyTable(src, src.TextStyleTableId, dest.TextStyleTableId);
            CopyTable(src, src.DimStyleTableId, dest.DimStyleTableId);
        }

        static void CopyTable(Database src, ObjectId srcTable, ObjectId destTable)
        {
            var ids = new ObjectIdCollection();
            using (Transaction tr = src.TransactionManager.StartTransaction())
            {
                var table = (SymbolTable)tr.GetObject(srcTable, OpenMode.ForRead);
                foreach (ObjectId id in table) ids.Add(id);
                tr.Commit();
            }
            if (ids.Count > 0)
                src.WblockCloneObjects(ids, destTable, new IdMapping(), DuplicateRecordCloning.Replace, false);
        }

        // Like a person: always the nearest object next
        static List<Item> NearestOrder(List<Item> src, Point3d from)
        {
            if (src.Count > NearestLimit)
                return src.OrderBy(i => i.Start.X).ThenBy(i => i.Start.Y).ToList();

            var rest = new List<Item>(src);
            var result = new List<Item>(src.Count);
            Point3d cur = from;
            while (rest.Count > 0)
            {
                int bi = 0;
                double bd = double.MaxValue;
                for (int i = 0; i < rest.Count; i++)
                {
                    double dx = rest[i].Start.X - cur.X, dy = rest[i].Start.Y - cur.Y;
                    double d = dx * dx + dy * dy;
                    if (d < bd) { bd = d; bi = i; }
                }
                Item it = rest[bi];
                result.Add(it);
                cur = it.End;
                rest[bi] = rest[rest.Count - 1];
                rest.RemoveAt(rest.Count - 1);
            }
            return result;
        }

        static bool IsShown(Transaction tr, Entity ent, Dictionary<ObjectId, bool> cache)
        {
            if (!ent.Visible) return false;
            bool shown;
            if (!cache.TryGetValue(ent.LayerId, out shown))
            {
                var ltr = (LayerTableRecord)tr.GetObject(ent.LayerId, OpenMode.ForRead);
                shown = !(ltr.IsOff || ltr.IsFrozen);
                cache[ent.LayerId] = shown;
            }
            return shown;
        }

        static int PhaseOf(string layer)
        {
            string u = Fold(layer);
            foreach (string k in FirstKeys) if (u.Contains(k)) return 0;
            foreach (string k in LastKeys) if (u.Contains(k)) return 2;
            return 1;
        }

        // "Kích thước_01" -> "KICHTHUOC01"
        static string Fold(string s)
        {
            string d = (s ?? "").Replace('đ', 'd').Replace('Đ', 'D').Normalize(NormalizationForm.FormD);
            var sb = new StringBuilder(d.Length);
            foreach (char c in d)
            {
                if (CharUnicodeInfo.GetUnicodeCategory(c) == UnicodeCategory.NonSpacingMark) continue;
                if (char.IsLetterOrDigit(c)) sb.Append(char.ToUpperInvariant(c));
            }
            return sb.ToString();
        }
    }
}
