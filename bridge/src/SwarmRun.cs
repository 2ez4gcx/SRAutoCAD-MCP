// SwarmRebuild in the bridge: swarm_rebuild / swarm_status / swarm_stop, and the commands SRSWARM / SRSWARMSTOP typed in
// AutoCAD. A show for demo videos: up to 30 coloured cursors replay an existing drawing into the open one stroke by
// stroke. It is an animation of a finished drawing; the source file is only read.
using System;
using System.Collections.Generic;
using System.IO;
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
        public string Path;
        public double Seconds = 45;
        public int Agents = 8;
        public bool Sound;
        public bool AllowExisting;
        public Extents3d? Window;
    }

    public static class SwarmRun
    {
        public const int MaxAgents = 30;
        public const double MinSeconds = 3, MaxSeconds = 1800;

        public static bool Running { get { return Player.Current != null; } }

        public const string BusyMessage =
            "SwarmRebuild is rebuilding the drawing: tools that change the drawing wait until it ends. " +
            "Call swarm_status to follow it, or swarm_stop to finish at once (the rest of the drawing is added).";

        /// <summary>Whether a bridge command must wait for the run (it would edit the drawing under the animation).</summary>
        public static bool Blocks(Command def)
        {
            if (!Running || def == null) return false;
            if (def.Name == "swarm_stop" || def.Name == "swarm_status" || def.Name == "swarm_rebuild") return false;
            return def.Mode == Mode.Write || def.Mode == Mode.CommandContext || def.Mode == Mode.Lisp;
        }

        /// <summary>Starts a run. On AutoCAD's main thread with the document locked (a command, or a Write job).</summary>
        public static Dictionary<string, object> Start(Document doc, SwarmOptions o)
        {
            if (Running) throw new McpError("A SwarmRebuild run is already going: wait for it (swarm_status) or call swarm_stop.");
            if (doc == null) throw new McpError("No drawing is open in AutoCAD: call new_drawing first.");
            if (string.IsNullOrWhiteSpace(o.Path)) throw new McpError("path (the source .dwg) is required");
            string path = System.IO.Path.GetFullPath(o.Path);
            if (!File.Exists(path)) throw new McpError("Source drawing not found: " + path);
            if (!string.Equals(System.IO.Path.GetExtension(path), ".dwg", StringComparison.OrdinalIgnoreCase))
                throw new McpError("The source must be a .dwg file: " + path);

            double seconds = Math.Max(MinSeconds, Math.Min(MaxSeconds, o.Seconds));
            int agentsWanted = Math.Max(1, Math.Min(MaxAgents, o.Agents));

            Database db = doc.Database;
            int existing = CountModelSpace(db);
            if (existing > 0 && !o.AllowExisting)
                throw new McpError("The open drawing is not empty (" + existing + " objects in model space): call new_drawing first, " +
                                   "or pass allow_existing=true to rebuild into it.");

            // Read the source into a side database (read only)
            var src = new Database(false, true);
            var plan = new Plan();
            List<Item> items;
            try
            {
                src.ReadDwgFile(path, FileOpenMode.OpenForReadAndAllShare, true, "");
                src.CloseInput(true);
                items = Planner.Collect(src, plan, o.Window);
            }
            catch (McpError)
            {
                src.Dispose();
                throw;
            }
            catch (System.Exception ex)
            {
                src.Dispose();
                throw new McpError("Cannot read the source drawing: " + Bridge.ErrorText(ex));
            }
            if (items.Count == 0)
            {
                src.Dispose();
                throw new McpError(o.Window.HasValue
                    ? "No visible object of the source model space lies in the window."
                    : "The model space of the source drawing has no visible object.");
            }

            // A few variables so that dashed lines and units look like the original
            try
            {
                db.Ltscale = src.Ltscale;
                db.Insunits = src.Insunits;
            }
            catch { /* not essential */ }
            string warning = null;
            try { Planner.SyncStyles(src, db); }
            catch (System.Exception ex)
            {
                warning = "Text and dimension styles were not copied first (" + ex.Message + "): typed text may use another font " +
                          "until each object is placed.";
            }

            // View on the drawing, start positions of the cursors on an ellipse around it
            Extents3d ext = plan.Extents;
            double viewH = ZoomTo(doc.Editor, ext);
            int n = Math.Max(1, Math.Min(agentsWanted, items.Count));
            var center = new Point3d((ext.MinPoint.X + ext.MaxPoint.X) / 2, (ext.MinPoint.Y + ext.MaxPoint.Y) / 2, 0);
            var starts = new Point3d[n];
            for (int a = 0; a < n; a++)
            {
                double ang = Math.PI / 2 + 2 * Math.PI * a / n;
                starts[a] = center + new Vector3d(Math.Cos(ang) * viewH * 0.65, Math.Sin(ang) * viewH * 0.42, 0);
            }

            Planner.Assign(items, plan, starts, seconds);
            var player = new Player(doc, src, plan, starts, viewH * Player.CursorScale, o.Sound, path, seconds);
            player.Start();

            try
            {
                doc.Editor.WriteMessage("\nSwarmRebuild: {0} đối tượng, {1} con trỏ, khoảng {2} giây. Gõ SRSWARMSTOP để dừng (phần còn lại hiện ngay).\n",
                                        plan.Total, plan.AgentCount, Math.Round(seconds));
            }
            catch { }

            var r = new Dictionary<string, object>
            {
                { "status", "started" },
                { "source", path },
                { "objects", plan.Total },
                { "hidden_objects_copied_at_end", plan.Rest.Count },
                { "agents", plan.AgentCount },
                { "target_s", seconds },
                { "phases", new Dictionary<string, object>
                    {
                        { "grids", plan.PhaseCounts[0] }, { "main", plan.PhaseCounts[1] }, { "annotation", plan.PhaseCounts[2] },
                    }
                },
                { "extents", new List<object> { U.Xy(ext.MinPoint), U.Xy(ext.MaxPoint) } },
                { "note", "The run goes on in AutoCAD on a timer; this call returns at once. swarm_status shows progress. " +
                          "Tools that change the drawing are refused until it ends or swarm_stop is called. " +
                          "It replays a finished drawing: describe it as an animation, not as AI drawing it." },
            };
            if (existing > 0) r["existing_objects_kept"] = existing;
            if (warning != null) r["warning"] = warning;
            return r;
        }

        public static Dictionary<string, object> Status()
        {
            Player p = Player.Current;
            if (p != null) return p.Progress();
            if (Player.LastResult != null) return new Dictionary<string, object>(Player.LastResult);
            return new Dictionary<string, object> { { "running", false }, { "note", "No SwarmRebuild run in this AutoCAD session yet." } };
        }

        public static Dictionary<string, object> Stop()
        {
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
                Agents = p.Int("agents", 8),
                Sound = p.Bool("sound", false),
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

        // Zooms on the extents keeping the window ratio; returns the view height (drawing units).
        // Assumes a plan view in WCS without view twist.
        static double ZoomTo(Editor ed, Extents3d ext)
        {
            double w = Math.Max(ext.MaxPoint.X - ext.MinPoint.X, 1e-6);
            double h = Math.Max(ext.MaxPoint.Y - ext.MinPoint.Y, 1e-6);
            double ratio = 1.6;
            try
            {
                var scr = (Point2d)AcApp.GetSystemVariable("SCREENSIZE");
                if (scr.Y > 0) ratio = scr.X / scr.Y;
            }
            catch { }
            double viewH = Math.Max(h, w / ratio) * 1.12;
            using (ViewTableRecord view = ed.GetCurrentView())
            {
                view.CenterPoint = new Point2d((ext.MinPoint.X + ext.MaxPoint.X) / 2, (ext.MinPoint.Y + ext.MaxPoint.Y) / 2);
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
        static int _agents = 8;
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

            var pio = new PromptIntegerOptions("\nSố con trỏ tối đa")
            {
                LowerLimit = 1, UpperLimit = SwarmRun.MaxAgents, DefaultValue = _agents, UseDefaultValue = true,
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

        [CommandMethod("SRSWARMSTOP", CommandFlags.Modal)]
        public void SwarmStopCommand()
        {
            Document doc = AcApp.DocumentManager.MdiActiveDocument;
            if (!SwarmRun.Running)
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
