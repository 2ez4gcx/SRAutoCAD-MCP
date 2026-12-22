// SwarmRebuild - reads the source model: what each object is, how long it takes to draw (its weight) and which job it
// belongs to; the crew (SwarmCrew.cs) then shares the jobs. Also what goes over before the show: styles and layers.
using System;
using System.Collections.Generic;
using System.Linq;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace AcadMcp.SwarmRebuild
{
    // One object of the source drawing, with what the animation needs
    internal sealed class Item
    {
        public ObjectId Id;          // id in the source database
        public Extents3d Ext;
        public Point3d Start, End;   // the cursor goes to Start and ends at End
        public Work Work;            // the object as the crew sees it: job, weight, place

        // Strokes of the object (made when a cursor takes the object, dropped when it is drawn)
        public List<Part> Parts;
        public double[] Cum;         // cumulated time mark of each stroke, 0..1
    }

    internal sealed class Plan
    {
        public readonly List<Item> Items = new List<Item>();
        public readonly ObjectIdCollection Rest = new ObjectIdCollection(); // hidden or infinite: copied silently at the end
        public List<Member> Crew;
        public double Unit;           // seconds per unit of weight
        public double Expected;       // seconds the drawing takes
        public Extents3d Extents;
        public bool HasExtents;

        public List<Work> Works { get { return Items.Select(i => i.Work).ToList(); } }
    }

    internal static class Planner
    {
        const double MaxWeight = 7;    // the most complex object takes 7 times as long as a line
        const double Slowest = 1.5;    // seconds for a line at most: a small drawing ends early

        static bool Intersects(Extents3d a, Extents3d w)
        {
            return a.MinPoint.X <= w.MaxPoint.X && a.MaxPoint.X >= w.MinPoint.X &&
                   a.MinPoint.Y <= w.MaxPoint.Y && a.MaxPoint.Y >= w.MinPoint.Y;
        }

        // The whole model space of the source drawing (or what crosses the window), or only the objects given
        public static void Collect(Database src, Plan plan, Extents3d? window, IEnumerable<ObjectId> only = null)
        {
            var layerShown = new Dictionary<ObjectId, bool>();
            var blockSize = new Dictionary<ObjectId, int>();

            using (Transaction tr = src.TransactionManager.StartTransaction())
            {
                var ms = (BlockTableRecord)tr.GetObject(SymbolUtilityServices.GetBlockModelSpaceId(src), OpenMode.ForRead);
                foreach (ObjectId id in only ?? ms.Cast<ObjectId>())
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

                    var it = new Item { Id = id, Ext = ext, Start = ext.MinPoint, End = ext.MaxPoint };

                    // Rough start/end to share the work; the exact ones are taken when drawing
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

                    double weight;
                    try { weight = Math.Max(1, Math.Min(MaxWeight, WeightOf(tr, ent, blockSize))); }
                    catch { weight = 1.5; }
                    it.Work = new Work
                    {
                        Job = Jobs.Of(ent.Layer, KindOf(ent)), Weight = weight,
                        X = it.Start.X, Y = it.Start.Y, EndX = it.End.X, EndY = it.End.Y,
                    };

                    if (plan.HasExtents) plan.Extents.AddExtents(ext);
                    else { plan.Extents = ext; plan.HasExtents = true; }

                    plan.Items.Add(it);
                }
                tr.Commit();
            }
        }

        static Kind KindOf(Entity e)
        {
            if (e is Dimension) return Kind.Dimension;
            if (e is Hatch) return Kind.Hatch;
            if (e is Table) return Kind.Table;          // a Table is a BlockReference too: first
            if (e is BlockReference) return Kind.Block;
            if (e is DBText || e is MText || e is MLeader || e is Leader) return Kind.Text;
            return Kind.Line;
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

        /// <summary>Who does what, and how fast, so that the drawing is done after about 'seconds'.</summary>
        public static void Assign(Plan plan, int agents, double seconds)
        {
            List<Work> works = plan.Works;
            plan.Crew = Crew.Build(works, agents);
            double length = Math.Max(1e-6, Crew.Duration(works, plan.Crew));
            plan.Unit = Math.Max(1e-4, Math.Min(Slowest, seconds / length));
            plan.Expected = length * plan.Unit;
        }

        // ------------------------------------------------------------------ styles and layers of the source

        /// <summary>
        /// An empty target takes over what makes the source look as it does: its text and dimension styles, its layers
        /// (the open drawing's own of the same name are replaced), the drawing variables that change how objects look and
        /// the drawing properties (title blocks read them). Returns the blocks it has already with another look.
        /// </summary>
        public static Dictionary<string, object> TakeOver(Database src, Database dest)
        {
            var other = new Dictionary<string, object>();
            Differing(src, dest, d => d.BlockTableId, "blocks", other, BlockLook);
            dest.Ltscale = src.Ltscale;
            dest.Insunits = src.Insunits;
            dest.Measurement = src.Measurement;
            dest.Pdmode = src.Pdmode;
            dest.Pdsize = src.Pdsize;
            dest.Psltscale = src.Psltscale;
            dest.SummaryInfo = src.SummaryInfo;
            ObjectContextCollection scales = dest.ObjectContextManager.GetContextCollection("ACDB_ANNOTATIONSCALES");
            AnnotationScale now = src.Cannoscale;
            if (!scales.HasContext(now.Name)) scales.AddContext(new AnnotationScale { Name = now.Name, PaperUnits = now.PaperUnits, DrawingUnits = now.DrawingUnits });
            dest.Cannoscale = (AnnotationScale)scales.GetContext(now.Name);
            CopyTable(src, src.LayerTableId, dest.LayerTableId, DuplicateRecordCloning.Replace);
            CopyTable(src, src.TextStyleTableId, dest.TextStyleTableId, DuplicateRecordCloning.Replace);
            CopyTable(src, src.DimStyleTableId, dest.DimStyleTableId, DuplicateRecordCloning.Replace);
            return other;
        }

        static string BlockLook(SymbolTableRecord r, Transaction tr)
        {
            var b = (BlockTableRecord)r;
            if (b.IsLayout || b.IsAnonymous) return null;
            int n = 0;
            var x = new Extents3d();
            foreach (ObjectId id in b)
            {
                n++;
                try { x.AddExtents(((Entity)tr.GetObject(id, OpenMode.ForRead)).GeometricExtents); } catch { }
            }
            return n + "|" + Math.Round(x.MinPoint.X) + "|" + Math.Round(x.MinPoint.Y) + "|" + Math.Round(x.MaxPoint.X) + "|" + Math.Round(x.MaxPoint.Y);
        }

        /// <summary>
        /// A target with a drawing in it keeps its own styles, layers and variables: only names it does not have come
        /// over. Returns the names both have with another look (the objects that use them follow the open drawing).
        /// </summary>
        public static Dictionary<string, object> Join(Database src, Database dest)
        {
            var other = new Dictionary<string, object>();
            Differing(src, dest, d => d.TextStyleTableId, "text_styles", other, (r, tr) =>
            {
                var t = (TextStyleTableRecord)r;
                return t.FileName + "|" + t.BigFontFileName + "|" + t.Font.TypeFace + "|" + Math.Round(t.XScale, 3) + "|" + Math.Round(t.ObliquingAngle, 3);
            });
            Differing(src, dest, d => d.DimStyleTableId, "dimension_styles", other, (r, tr) =>
            {
                var s = (DimStyleTableRecord)r;
                return string.Join("|", new[] { s.Dimscale, s.Dimtxt, s.Dimasz, s.Dimexe, s.Dimexo, s.Dimgap, s.Dimlfac, s.Dimtad, s.Dimdec }.Select(v => Math.Round(v, 3)));
            });
            Differing(src, dest, d => d.LayerTableId, "layers", other, (r, tr) => ((LayerTableRecord)r).Color.ToString() + (((LayerTableRecord)r).IsOff || ((LayerTableRecord)r).IsFrozen));
            Differing(src, dest, d => d.BlockTableId, "blocks", other, BlockLook);
            CopyTable(src, src.TextStyleTableId, dest.TextStyleTableId, DuplicateRecordCloning.Ignore);
            CopyTable(src, src.DimStyleTableId, dest.DimStyleTableId, DuplicateRecordCloning.Ignore);
            return other;
        }

        static void Differing(Database src, Database dest, Func<Database, ObjectId> table, string key, Dictionary<string, object> into,
                              Func<SymbolTableRecord, Transaction, string> look)
        {
            Dictionary<string, string> a = Looks(src, table(src), look), b = Looks(dest, table(dest), look);
            string v;
            List<object> names = a.Where(p => b.TryGetValue(p.Key, out v) && v != p.Value).Select(p => (object)p.Key).ToList();
            if (names.Count > 0) into[key] = names;
        }

        static Dictionary<string, string> Looks(Database db, ObjectId tableId, Func<SymbolTableRecord, Transaction, string> look)
        {
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            using (Transaction tr = db.TransactionManager.StartOpenCloseTransaction())
            {
                foreach (ObjectId id in (SymbolTable)tr.GetObject(tableId, OpenMode.ForRead))
                {
                    var r = (SymbolTableRecord)tr.GetObject(id, OpenMode.ForRead);
                    string s;
                    try { s = look(r, tr); } catch { continue; }
                    if (s != null && !string.IsNullOrEmpty(r.Name)) d[r.Name] = s;
                }
                tr.Commit();
            }
            return d;
        }

        static void CopyTable(Database src, ObjectId srcTable, ObjectId destTable, DuplicateRecordCloning how)
        {
            var ids = new ObjectIdCollection();
            using (Transaction tr = src.TransactionManager.StartTransaction())
            {
                foreach (ObjectId id in (SymbolTable)tr.GetObject(srcTable, OpenMode.ForRead))
                {
                    var r = (SymbolTableRecord)tr.GetObject(id, OpenMode.ForRead);
                    var l = r as LayerTableRecord;
                    if (r.IsDependent || (l != null && l.Name == "0" && l.IsFrozen)) continue;   // of an xref; the current layer cannot be frozen
                    ids.Add(id);
                }
                tr.Commit();
            }
            if (ids.Count > 0) src.WblockCloneObjects(ids, destTable, new IdMapping(), how, false);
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
    }
}
