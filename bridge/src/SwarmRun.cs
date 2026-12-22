// SwarmRebuild in the bridge: swarm_rebuild / swarm_status / swarm_stop, and the commands SRSWARM / SRSWARMSTOP typed in
// AutoCAD. A show for demo videos: up to 30 coloured cursors replay an existing drawing into the open one stroke by
// stroke, each with one job (walls, doors, dimensions...) and named after it. It is an animation of a finished drawing;
// the source file is only read. New objects of the drawing tools are shown the same way: SwarmLive.cs.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.EditorInput;
using Autodesk.AutoCAD.Geometry;
using Autodesk.AutoCAD.Runtime;
using AcApp = Autodesk.AutoCAD.ApplicationServices.Application;
using Document = Autodesk.AutoCAD.ApplicationServices.Document;

[assembly: CommandClass(typeof(AcadMcp.SwarmRebuild.SwarmUserCommands))]

namespace AcadMcp.SwarmRebuild
{
    public sealed class SwarmOptions
    {
        public string Path;             // the source .dwg; null for new objects
        public double Seconds = 45;
        public int Agents;              // 0: as many as the drawing keeps busy
        public bool Sound;
        public bool Board = true;       // the list of the cursors at the left of the view
        public bool English;
        public bool AllowExisting;
        public Extents3d? Window;
    }

    public static class SwarmRun
    {
        public const int MaxAgents = 30;
        public const double MinSeconds = 3, MaxSeconds = 1800;

        public static bool Running { get { return Player.Current != null; } }

        /// <summary>An existing drawing is being replayed (not new objects, which are in the drawing already).</summary>
        public static bool Rebuilding { get { return Running && Player.Current.Stage is CopyStage; } }

        public const string BusyMessage =
            "SwarmRebuild is rebuilding the drawing: tools that change the drawing wait until it ends. " +
            "Call swarm_status to follow it, or swarm_stop to finish at once (the rest of the drawing is added).";

        /// <summary>Whether a bridge command must wait for the run (it would edit the drawing under the animation).</summary>
        public static bool Blocks(Command def)
        {
            if (!Rebuilding || def == null) return false;
            if (def.Name == "swarm_stop" || def.Name == "swarm_status" || def.Name == "swarm_rebuild") return false;
            return def.Mode == Mode.Write || def.Mode == Mode.CommandContext || def.Mode == Mode.Lisp;
        }

        /// <summary>Starts a run. On AutoCAD's main thread with the document locked (a command, or a Write job).</summary>
        public static Dictionary<string, object> Start(Document doc, SwarmOptions o)
        {
            if (Live.Showing) Live.Finish();   // new objects still being drawn: they appear at once
            if (Running) throw new McpError("A SwarmRebuild run is already going: wait for it (swarm_status) or call swarm_stop.");
            if (doc == null) throw new McpError("No drawing is open in AutoCAD: call new_drawing first.");
            if (string.IsNullOrWhiteSpace(o.Path)) throw new McpError("path (the source .dwg) is required");
            string path = System.IO.Path.GetFullPath(o.Path);
            if (!File.Exists(path)) throw new McpError("Source drawing not found: " + path);
            if (!string.Equals(System.IO.Path.GetExtension(path), ".dwg", StringComparison.OrdinalIgnoreCase))
                throw new McpError("The source must be a .dwg file: " + path);

            o.Path = path;
            double seconds = Math.Max(MinSeconds, Math.Min(MaxSeconds, o.Seconds));

            Database db = doc.Database;
            int existing = CountModelSpace(db);
            if (existing > 0 && !o.AllowExisting)
                throw new McpError("The open drawing is not empty (" + existing + " objects in model space): call new_drawing first, " +
                                   "or pass allow_existing=true to rebuild into it.");

            // Read the source into a side database (read only)
            var src = new Database(false, true);
            try
            {
                var plan = new Plan();
                try
                {
                    src.ReadDwgFile(path, FileOpenMode.OpenForReadAndAllShare, true, "");
                    src.CloseInput(true);
                    Planner.Collect(src, plan, o.Window);
                }
                catch (System.Exception ex)
                {
                    throw new McpError("Cannot read the source drawing: " + Bridge.ErrorText(ex));
                }
                if (plan.Items.Count == 0)
                    throw new McpError(o.Window.HasValue
                        ? "No visible object of the source model space lies in the window."
                        : "The model space of the source drawing has no visible object.");
                return Run(doc, src, plan, o, seconds, existing);
            }
            catch
            {
                if (!Running) src.Dispose();   // a run that has started closes it itself
                throw;
            }
        }

        static Dictionary<string, object> Run(Document doc, Database src, Plan plan, SwarmOptions o, double seconds, int existing)
        {
            Database db = doc.Database;
            var warnings = new List<object>();
            Dictionary<string, object> own = null;
            int views = 0;
            try
            {
                if (existing > 0) own = Planner.Join(src, db);
                else
                {
                    own = Planner.TakeOver(src, db);
                    if (!o.Window.HasValue) views = Views.CopyStore(src, db);
                }
            }
            catch (System.Exception ex)
            {
                warnings.Add("Not all styles and settings of the source were taken over (" + ex.Message + "): some objects may look different.");
            }
            if (own != null && own.Count > 0)
                warnings.Add("The open drawing has styles, layers or blocks of the same name that look different (kept_from_open_drawing): the " +
                             "objects using them follow the open drawing.");

            Planner.Assign(plan, Math.Min(MaxAgents, o.Agents), seconds);
            int n = plan.Crew.Count;

            Extents3d ext = plan.Extents;
            Open(doc, new CopyStage(doc, src, plan, o.Path), plan, o, false);

            try
            {
                doc.Editor.WriteMessage(o.English
                    ? "\nSwarmRebuild: {0} objects, {1} cursors, about {2} seconds. Type SRSWARMSTOP to stop (the rest appears at once).\n"
                    : "\nSwarmRebuild: {0} đối tượng, {1} con trỏ, khoảng {2} giây. Gõ SRSWARMSTOP để dừng (phần còn lại hiện ngay).\n",
                    plan.Items.Count, n, Math.Round(plan.Expected));
            }
            catch { }

            var r = new Dictionary<string, object>
            {
                { "status", "started" },
                { "source", o.Path },
                { "objects", plan.Items.Count },
                { "hidden_objects_copied_at_end", plan.Rest.Count },
                { "agents", n },
                { "crew", plan.Crew.Select(m => (object)new Dictionary<string, object>
                    {
                        { "job", string.Join(" + ", m.Stints.Select(t => Jobs.All[t.Job].Name(o.English) + (t.Of > 1 ? " " + t.No : ""))) },
                        { "objects", m.Stints.Sum(t => t.Works.Count) },
                    }).ToList()
                },
                { "expected_s", Math.Round(plan.Expected, 1) },
                { "extents", new List<object> { U.Xy(ext.MinPoint), U.Xy(ext.MaxPoint) } },
                { "note", "The run goes on in AutoCAD on a timer; this call returns at once. swarm_status shows progress. " +
                          "Tools that change the drawing are refused until it ends or swarm_stop is called. Model space only: layouts are not copied. " +
                          "It replays a finished drawing, the jobs are read from its layers: describe it as an animation, not as AI drawing it." },
            };
            if (plan.Expected < seconds * 0.9) r["shorter_than_asked"] = "The drawing is small: it is done sooner than the " + Math.Round(seconds) + " s asked for.";
            if (views > 0) r["views_kept"] = views;
            if (existing > 0) r["existing_objects_kept"] = existing;
            if (own != null && own.Count > 0) r["kept_from_open_drawing"] = own;
            if (warnings.Count > 0) r["warnings"] = warnings;
            return r;
        }

        /// <summary>
        /// The view on the drawing, with room for the board at its left; the cursors start from their line on the board,
        /// without a board from an ellipse around the drawing. keepView: only move the view when it has to.
        /// </summary>
        internal static void Open(Document doc, Stage stage, Plan plan, SwarmOptions o, bool keepView)
        {
            int n = plan.Crew.Count;
            double left = o.Board ? Board.WidthShare(n) : 0, ratio = ScreenRatio(), viewH = 0;
            Point3d center = Point3d.Origin;
            bool stay = false;
            if (keepView)
            {
                viewH = Convert.ToDouble(AcApp.GetSystemVariable("VIEWSIZE"));
                center = ((Point3d)AcApp.GetSystemVariable("VIEWCTR")).TransformBy(doc.Editor.CurrentUserCoordinateSystem);
                stay = Live.WellInView(plan.Extents, center, viewH, ratio, left);
            }
            if (!stay) viewH = ZoomTo(doc.Editor, plan.Extents, left, keepView ? 0.3 * ModelHeight(doc.Database) : 0, out center);
            var starts = new Point3d[n];
            for (int a = 0; a < n; a++)
            {
                double ang = Math.PI / 2 + 2 * Math.PI * a / n;
                starts[a] = o.Board ? Board.Beside(center, viewH, ratio, n, a)
                                    : center + new Vector3d(Math.Cos(ang) * viewH * 0.65, Math.Sin(ang) * viewH * 0.42, 0);
            }
            new Player(doc, stage, plan, starts, viewH * Player.CursorScale, o).Start();
        }

        // So that a small addition is seen with what lies around it
        static double ModelHeight(Database db)
        {
            try
            {
                double h = db.Extmax.Y - db.Extmin.Y;
                return h > 0 && h < 1e9 ? h : 0;
            }
            catch { return 0; }
        }

        public static Dictionary<string, object> Status()
        {
            if (Live.Showing) return Live.Progress();
            Player p = Player.Current;
            if (p != null) return p.Progress();
            if (Player.LastResult != null) return new Dictionary<string, object>(Player.LastResult);
            return new Dictionary<string, object> { { "running", false }, { "note", "No SwarmRebuild run in this AutoCAD session yet." } };
        }

        public static Dictionary<string, object> Stop()
        {
            if (Live.Showing) { Live.Finish(); return Status(); }
            Player p = Player.Current;
            if (p == null)
            {
                var r = Status();
                r["note"] = "No run was going.";
                return r;
            }
            p.Stop(true);
            return Status();
        }

        // ------------------------------------------------------------------ bridge commands

        public static object ToolStart(Ctx ctx, P p)
        {
            var o = new SwarmOptions
            {
                Path = p.ReqStr("path"),
                Seconds = p.Num("seconds", 45),
                Agents = Math.Max(0, p.Int("agents", 0)),
                Sound = p.Bool("sound", false),
                Board = p.Bool("board", true),
                English = p.Str("language") == "en",
                AllowExisting = p.Bool("allow_existing", false),
            };
            if (p.Has("window"))
            {
                List<Point3d> w = U.Pts(p, "window", 2);
                var e = new Extents3d(w[0], w[0]);
                e.AddPoint(w[1]);
                if (e.MaxPoint.X - e.MinPoint.X <= 0 || e.MaxPoint.Y - e.MinPoint.Y <= 0)
                    throw new McpError("window must have a width and a height");
                o.Window = e;
            }
            return Start(ctx.Doc, o);
        }

        public static object ToolStatus(Ctx ctx, P p) { return Status(); }

        public static object ToolStop(Ctx ctx, P p) { return Stop(); }

        // ------------------------------------------------------------------ helpers

        static int CountModelSpace(Database db)
        {
            int count = 0;
            using (Transaction tr = db.TransactionManager.StartTransaction())
            {
                var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                var ms = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForRead);
                foreach (ObjectId id in ms) count++;
                tr.Commit();
            }
            return count;
        }

        /// <summary>Width of the drawing window over its height.</summary>
        internal static double ScreenRatio()
        {
            try
            {
                var scr = (Point2d)AcApp.GetSystemVariable("SCREENSIZE");
                if (scr.X > 0 && scr.Y > 0) return scr.X / scr.Y;
            }
            catch { }
            return 1.6;
        }

        // Zooms on the extents with a strip kept free at the left (left: its width as a share of the view height).
        // least: a view height not to go below. Returns the view height (drawing units). Assumes a plan view in WCS without view twist.
        static double ZoomTo(Editor ed, Extents3d ext, double left, double least, out Point3d center)
        {
            double w = Math.Max(ext.MaxPoint.X - ext.MinPoint.X, 1e-6);
            double h = Math.Max(ext.MaxPoint.Y - ext.MinPoint.Y, 1e-6);
            double ratio = ScreenRatio(), room = Math.Max(ratio - left, ratio * 0.5);
            double viewH = Math.Max(Math.Max(h, w / room) * 1.08, least);
            center = new Point3d((ext.MinPoint.X + ext.MaxPoint.X) / 2 - (ratio - room) * viewH / 2, (ext.MinPoint.Y + ext.MaxPoint.Y) / 2, 0);
            using (ViewTableRecord view = ed.GetCurrentView())
            {
                view.CenterPoint = new Point2d(center.X, center.Y);
                view.Height = viewH;
                view.Width = viewH * ratio;
                ed.SetCurrentView(view);
            }
            return viewH;
        }
    }

    // ------------------------------------------------------------------ commands typed in AutoCAD
    public class SwarmUserCommands
    {
        // Kept between runs in the same AutoCAD session
        static double _seconds = 45;
        static int _agents;
        static bool _sound = true;

        [CommandMethod("SRSWARM", CommandFlags.Modal)]
        public void SwarmCommand()
        {
            Document doc = AcApp.DocumentManager.MdiActiveDocument;
            if (doc == null) return;
            Editor ed = doc.Editor;
            if (SwarmRun.Running)
            {
                ed.WriteMessage("\nĐang có một lượt dựng chạy. Gõ SRSWARMSTOP để dừng trước.");
                return;
            }

            bool allowExisting = false;
            if (CountModelSpaceSafe(doc) > 0)
            {
                bool? go = AskYesNo(ed, "\nBản vẽ hiện tại không trống. Vẫn dựng vào đây?", false);
                if (go != true) return;
                allowExisting = true;
            }

            var pfo = new PromptOpenFileOptions("\nChọn bản vẽ nguồn") { Filter = "Bản vẽ AutoCAD (*.dwg)|*.dwg" };
            PromptFileNameResult pfr = ed.GetFileNameForOpen(pfo);
            if (pfr.Status != PromptStatus.OK) return;

            var pdo = new PromptDoubleOptions("\nThời lượng mong muốn (giây)")
            {
                AllowNegative = false, AllowZero = false, DefaultValue = _seconds, UseDefaultValue = true,
            };
            PromptDoubleResult pdr = ed.GetDouble(pdo);
            if (pdr.Status != PromptStatus.OK) return;
            _seconds = pdr.Value;

            var pio = new PromptIntegerOptions("\nSố con trỏ, mỗi con trỏ một việc (0 = tự chọn)")
            {
                LowerLimit = 0, UpperLimit = SwarmRun.MaxAgents, DefaultValue = _agents, UseDefaultValue = true,
            };
            PromptIntegerResult pir = ed.GetInteger(pio);
            if (pir.Status != PromptStatus.OK) return;
            _agents = pir.Value;

            bool? snd = AskYesNo(ed, "\nPhát âm thanh?", _sound);
            if (snd == null) return;
            _sound = snd.Value;

            try
            {
                SwarmRun.Start(doc, new SwarmOptions
                {
                    Path = pfr.StringResult, Seconds = _seconds, Agents = _agents, Sound = _sound, AllowExisting = allowExisting,
                });
            }
            catch (System.Exception ex)
            {
                ed.WriteMessage("\nSwarmRebuild: " + ex.Message);
            }
        }

        [CommandMethod("SRSWARMSTOP", CommandFlags.Session)]   // also typed in another drawing
        public void SwarmStopCommand()
        {
            Document doc = AcApp.DocumentManager.MdiActiveDocument;
            if (!SwarmRun.Running && !Live.Showing)
            {
                if (doc != null) doc.Editor.WriteMessage("\nKhông có lượt dựng nào đang chạy.");
                return;
            }
            SwarmRun.Stop();
        }

        static int CountModelSpaceSafe(Document doc)
        {
            try
            {
                using (Transaction tr = doc.Database.TransactionManager.StartTransaction())
                {
                    var ms = (BlockTableRecord)tr.GetObject(SymbolUtilityServices.GetBlockModelSpaceId(doc.Database), OpenMode.ForRead);
                    int n = 0;
                    foreach (ObjectId id in ms) { n++; break; }
                    tr.Commit();
                    return n;
                }
            }
            catch { return 0; }
        }

        static bool? AskYesNo(Editor ed, string message, bool defaultYes)
        {
            var pko = new PromptKeywordOptions(message);
            pko.Keywords.Add("Co");
            pko.Keywords.Add("Khong");
            pko.Keywords.Default = defaultYes ? "Co" : "Khong";
            pko.AllowNone = true;
            PromptResult pr = ed.GetKeywords(pko);
            if (pr.Status == PromptStatus.None) return defaultYes;
            if (pr.Status != PromptStatus.OK) return null;
            return pr.StringResult == "Co";
        }
    }
}
