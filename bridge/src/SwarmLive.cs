// SwarmRebuild for a new drawing: what the drawing tools have just made in the open drawing is shown stroke by stroke.
// The objects are in the drawing, whole, from the moment the tool returns (saving, takeoffs, undo and the next tools see
// them); only their display is held back (Veil) until a cursor has drawn them. If anything goes wrong they simply appear.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using Autodesk.AutoCAD.GraphicsInterface;
using Autodesk.AutoCAD.Runtime;
using AcApp = Autodesk.AutoCAD.ApplicationServices.Application;
using Document = Autodesk.AutoCAD.ApplicationServices.Document;
using DocumentCollectionEventArgs = Autodesk.AutoCAD.ApplicationServices.DocumentCollectionEventArgs;
using DocumentLock = Autodesk.AutoCAD.ApplicationServices.DocumentLock;
using Timer = System.Windows.Forms.Timer;

namespace AcadMcp.SwarmRebuild
{
    /// <summary>Objects AutoCAD does not display for now. The drawing itself is not touched.</summary>
    internal sealed class Veil : DrawableOverrule
    {
        static readonly RXClass Entities = RXObject.GetClass(typeof(Entity));

        readonly HashSet<ObjectId> _ids = new HashSet<ObjectId>();
        bool _on, _before;

        public void Add(ObjectId id)
        {
            _ids.Add(id);
            if (_on) return;
            _on = true;
            _before = Overruling;
            SetCustomFilter();
            AddOverrule(Entities, this, true);
            Overruling = true;
        }

        public bool Remove(ObjectId id) { return _ids.Remove(id); }

        /// <summary>Objects still held back in a drawing (all drawings: null).</summary>
        public List<ObjectId> Of(Database db) { return _ids.Where(id => db == null || id.Database == db).ToList(); }

        /// <summary>Off when nothing is held back, so that AutoCAD works as without it.</summary>
        public void Rest()
        {
            if (!_on || _ids.Count > 0) return;
            _on = false;
            RemoveOverrule(Entities, this);
            Overruling = _before;
        }

        public override bool IsApplicable(RXObject subject)
        {
            var o = subject as DBObject;
            if (o == null || _ids.Count == 0) return false;
            return _ids.Contains(o.ObjectId) || (o is AttributeReference && _ids.Contains(o.OwnerId));
        }

        public override bool WorldDraw(Drawable drawable, WorldDraw wd) { return true; }   // all is said: nothing to see
        public override void ViewportDraw(Drawable drawable, ViewportDraw vd) { }
    }

    /// <summary>Objects of the open drawing itself, held back until they are drawn.</summary>
    internal sealed class LiveStage : Stage
    {
        readonly Document _doc;
        readonly List<ObjectId> _all;
        List<ObjectId> _again = new List<ObjectId>();
        int _early;
        const int Early = 3;

        public LiveStage(Document doc, List<ObjectId> all) { _doc = doc; _all = all; }

        public override Database Source { get { return _doc.Database; } }
        public override string What { get { return "new objects of the drawing tools (they are all in the drawing already)"; } }
        public override string Title(bool en) { return en ? "DRAWING, STROKE BY STROKE" : "VẼ TỪNG NÉT"; }
        public override string Name { get { return Path.GetFileName(_doc.Name); } }

        public override string Ended(bool en, bool cancelled)
        {
            return en ? (cancelled ? "stopped, the new objects are all shown." : "the new objects are drawn.")
                      : (cancelled ? "đã dừng, đối tượng mới hiện đủ." : "đã vẽ xong phần mới.");
        }

        // another layout is on the screen, or the objects are gone (undone, or drawn again by an update)
        public override bool Over { get { return !Live.ModelOnScreen() || _all.All(Live.Gone); } }
        public override bool NextWaits { get { return Live.Waiting; } }

        // AutoCAD does not always show the first object let through into an empty view: the first ones are drawn once more
        // at the next tick
        public override bool Unsettled { get { return _again.Count > 0; } }

        public override void Show(IEnumerable<ObjectId> finished)
        {
            List<ObjectId> now = finished.ToList(), again = _again;
            _again = new List<ObjectId>();
            if (now.Count > 0 && _early < Early) { _early++; _again.AddRange(now); }
            if (now.Count > 0) Live.Lift(_doc, now);
            if (again.Count > 0) Live.Redraw(_doc, again);
        }

        public override string Complete()
        {
            Live.Lift(_doc, _all);
            Live.Redraw(_doc, _all);   // in the end as AutoCAD draws them together
            return null;
        }

        public override bool Regen { get { return false; } }
    }

    /// <summary>Takes the new objects of a drawing tool, and shows them once the tools pause or the show before is over.</summary>
    internal static class Live
    {
        sealed class Act
        {
            public Document Doc;
            public string View;           // the view it belongs to (a tool may draw one in several goes), or null
            public List<ObjectId> Ids;
            public SwarmOptions Options;
        }

        const double Pause = 0.5;           // seconds without a new object: the tool is done
        const double SmallInView = 0.3;     // the new objects take less of the view than this: go nearer

        static readonly Veil _veil = new Veil();
        static readonly List<Act> _next = new List<Act>();
        static Timer _timer;
        static DateTime _last;
        static double _pace = 1;
        static bool _busy;

        /// <summary>More objects wait for their turn.</summary>
        public static bool Waiting { get { return _next.Count > 0; } }

        /// <summary>New objects are being shown, or are about to be.</summary>
        public static bool Showing { get { return Waiting || Playing; } }

        static bool Playing { get { return Player.Current != null && Player.Current.Stage is LiveStage; } }

        // Commands that look at the drawing or leave it: they wait until all is shown
        static readonly HashSet<string> Lookers = new HashSet<string>
        {
            "screenshot", "export_pdf", "create_layout", "close_drawing", "new_drawing", "open_drawing", "run_lisp",
        };

        /// <summary>For swarm_status while nothing plays yet, and how much is waiting.</summary>
        public static Dictionary<string, object> Progress()
        {
            var r = Player.Current != null ? Player.Current.Progress() : new Dictionary<string, object> { { "running", true }, { "state", "starting" } };
            if (Waiting) r["waiting"] = new Dictionary<string, object> { { "views", Scenes().Count }, { "objects", _next.Sum(a => a.Ids.Count) } };
            return r;
        }

        public static bool Holds(Command def) { return Showing && Lookers.Contains(def.Name); }

        // ------------------------------------------------------------------ taking the objects of a tool

        /// <summary>
        /// Around a drawing command, the document locked: holds back what it adds to the model space, when the call asks
        /// for the show (live) and the user can see it. Null: nothing to do.
        /// </summary>
        public static IDisposable Capture(Ctx ctx, P p)
        {
            if (!p.Has("live") || SwarmRun.Rebuilding || !ModelOnScreen()) return null;
            var l = new P(p.Raw("live"), "live");
            return new Net(ctx.Doc, p.Has("view") ? new P(p.Raw("view"), "view").Str("id") : null, new SwarmOptions
            {
                Seconds = Math.Max(0, l.Num("seconds", 0)),
                Agents = Math.Max(0, l.Int("agents", 0)),
                Sound = l.Bool("sound", false),
                Board = l.Bool("board", true),
                English = l.Str("language") == "en",
            });
        }

        sealed class Net : IDisposable
        {
            readonly Document _doc;
            readonly string _view;
            readonly SwarmOptions _opt;
            readonly ObjectId _ms;
            readonly List<ObjectId> _ids = new List<ObjectId>();

            public Net(Document doc, string view, SwarmOptions opt)
            {
                _doc = doc;
                _view = view;
                _opt = opt;
                _ms = SymbolUtilityServices.GetBlockModelSpaceId(doc.Database);
                doc.Database.ObjectAppended += OnAppended;
            }

            void OnAppended(object sender, ObjectEventArgs e)
            {
                try
                {
                    if (!(e.DBObject is Entity) || e.DBObject.OwnerId != _ms) return;
                    _ids.Add(e.DBObject.ObjectId);
                    _veil.Add(e.DBObject.ObjectId);
                }
                catch { }
            }

            public void Dispose()
            {
                _doc.Database.ObjectAppended -= OnAppended;
                // a failed command leaves nothing behind
                foreach (ObjectId id in _ids) if (Gone(id)) _veil.Remove(id);
                _ids.RemoveAll(Gone);
                _veil.Rest();
                if (_ids.Count == 0) return;
                if (!Showing) _pace = 1;   // a new series
                _next.Add(new Act { Doc = _doc, View = _view, Ids = _ids, Options = _opt });
                _last = DateTime.UtcNow;
                Wake();
            }
        }

        public static bool Gone(ObjectId id) { return id.IsNull || !id.IsValid || id.IsErased; }

        // ------------------------------------------------------------------ showing them

        static void Wake()
        {
            if (_timer == null)
            {
                _timer = new Timer { Interval = 100 };
                _timer.Tick += OnTick;
                AcApp.DocumentManager.DocumentToBeDestroyed += OnDocumentToBeDestroyed;
            }
            _timer.Start();
        }

        // What waits, as the scenes to come: one for each view, the view of the screen goes from one to the next
        static List<List<Act>> Scenes()
        {
            var scenes = new List<List<Act>>();
            foreach (Act a in _next)
            {
                List<Act> last = scenes.LastOrDefault();
                if (last != null && last[0].Doc == a.Doc && last[0].View == a.View) last.Add(a);
                else scenes.Add(new List<Act> { a });
            }
            return scenes;
        }

        static void OnTick(object sender, EventArgs e)
        {
            if (_busy) return;
            _busy = true;
            try
            {
                if (_next.Count == 0) { _timer.Stop(); return; }
                if (Player.Current != null) return;
                Document doc = AcApp.DocumentManager.MdiActiveDocument;
                if (doc == null || !doc.Editor.IsQuiescent) return;
                List<List<Act>> scenes = Scenes().Where(s => s[0].Doc == doc).ToList();
                if (scenes.Count == 0) return;   // of a drawing the user has left for now
                // the last one may still grow
                if (scenes.Count == 1 && (DateTime.UtcNow - _last).TotalSeconds < Pause) return;
                List<Act> acts = scenes[0];
                List<ObjectId> ids = acts.SelectMany(a => a.Ids).ToList();
                List<int> counts = scenes.Select(s => s.Sum(a => a.Ids.Count)).ToList();
                _pace = Math.Min(_pace, Crew.Pace(counts));   // kept to the last view of a series
                double seconds = Crew.SceneSeconds(counts[0], _pace);
                _next.RemoveAll(acts.Contains);
                bool plays = false;
                try { plays = Play(doc, ids, acts[acts.Count - 1].Options, seconds); }
                catch (System.Exception ex) { Bridge.Log("live drawing: " + ex); }
                if (!plays && !Playing) using (doc.LockDocument()) Lift(doc, ids);
            }
            finally
            {
                _busy = false;
            }
        }

        // False: nothing to show, the objects just appear. It only reads and moves the view, without a lock on the document:
        // each lock under which something changes is one more Undo step.
        static bool Play(Document doc, List<ObjectId> ids, SwarmOptions o, double auto)
        {
            if (!ModelOnScreen()) return false;
            ids.RemoveAll(Gone);
            var plan = new Plan();
            Planner.Collect(doc.Database, plan, null, ids);
            if (plan.Items.Count == 0) return false;
            // AutoCAD takes the new objects in while they are held back: else it swallows the first ones let through
            using (doc.LockDocument()) Redraw(doc, ids);
            Gfx.Flush(doc);
            double seconds = o.Seconds > 0 ? Math.Max(SwarmRun.MinSeconds, Math.Min(SwarmRun.MaxSeconds, o.Seconds)) : auto;
            Planner.Assign(plan, Math.Min(SwarmRun.MaxAgents, o.Agents), seconds);
            SwarmRun.Open(doc, new LiveStage(doc, ids), plan, o, true);   // what cannot be drawn by hand (plan.Rest) appears at the end
            return true;
        }

        /// <summary>
        /// A plan view of the model tab. The show is flat: in a layout or a 3D view the objects appear at once.
        /// </summary>
        public static bool ModelOnScreen()
        {
            try
            {
                if (Convert.ToInt32(AcApp.GetSystemVariable("TILEMODE")) != 1) return false;
                if (Math.Abs(Convert.ToDouble(AcApp.GetSystemVariable("VIEWTWIST"))) > 1e-6) return false;
                Document doc = AcApp.DocumentManager.MdiActiveDocument;
                if (doc == null) return false;
                Vector3d dir = ((Point3d)AcApp.GetSystemVariable("VIEWDIR")).GetAsVector().TransformBy(doc.Editor.CurrentUserCoordinateSystem);
                return dir.GetNormal().IsEqualTo(Vector3d.ZAxis, new Tolerance(1e-6, 1e-6));
            }
            catch { return false; }
        }

        /// <summary>The view stays when the new objects show well in it (beside the board).</summary>
        public static bool WellInView(Extents3d ext, Point3d center, double height, double ratio, double left)
        {
            double x0 = center.X - height * ratio / 2 + left * height, x1 = center.X + height * ratio / 2;
            double y0 = center.Y - height / 2, y1 = center.Y + height / 2;
            if (ext.MinPoint.X < x0 || ext.MaxPoint.X > x1 || ext.MinPoint.Y < y0 || ext.MaxPoint.Y > y1) return false;
            return ext.MaxPoint.X - ext.MinPoint.X >= SmallInView * (x1 - x0) || ext.MaxPoint.Y - ext.MinPoint.Y >= SmallInView * height;
        }

        // ------------------------------------------------------------------ letting them appear

        /// <summary>Shows objects from now on. The document is locked.</summary>
        public static void Lift(Document doc, IEnumerable<ObjectId> ids)
        {
            List<ObjectId> now = ids.Where(_veil.Remove).ToList();
            _veil.Rest();
            Redraw(doc, now);
        }

        /// <summary>
        /// Has AutoCAD draw objects again. They are not changed, so there is nothing for Undo (inside one lock on the
        /// document: a second one around this would leave a step). The document is locked.
        /// </summary>
        public static void Redraw(Document doc, IEnumerable<ObjectId> ids)
        {
            List<ObjectId> now = ids.Where(id => !Gone(id)).ToList();
            if (now.Count == 0) return;
            Database db = doc.Database;
            bool front = AcApp.DocumentManager.MdiActiveDocument == doc;   // else AutoCAD draws it when the user comes back
            db.DisableUndoRecording(true);
            try
            {
                using (Transaction tr = db.TransactionManager.StartOpenCloseTransaction())
                {
                    foreach (ObjectId id in now)
                    {
                        try { ((Entity)tr.GetObject(id, OpenMode.ForWrite, false, true)).RecordGraphicsModified(true); }
                        catch (System.Exception ex) { Bridge.Log("live drawing: " + ex.Message); }   // seen at the next regen
                    }
                    if (front) doc.TransactionManager.QueueForGraphicsFlush();
                    tr.Commit();
                }
            }
            finally
            {
                db.DisableUndoRecording(false);
            }
        }

        /// <summary>Everything appears now: swarm_stop, or a command that cannot wait any longer.</summary>
        public static void Finish()
        {
            List<Document> docs = _next.Select(a => a.Doc).Distinct().ToList();
            _next.Clear();
            if (Playing) Player.Current.Stop(true);
            foreach (Document doc in docs)
            {
                try { Gfx.InFront(doc, () => { using (doc.LockDocument()) Lift(doc, _veil.Of(doc.Database)); Gfx.Flush(doc); }); }
                catch (System.Exception ex) { Bridge.Log("live drawing: " + ex.Message); }
            }
        }

        static void OnDocumentToBeDestroyed(object sender, DocumentCollectionEventArgs e)
        {
            _next.RemoveAll(a => a.Doc == e.Document);
            try { foreach (ObjectId id in _veil.Of(e.Document.Database)) _veil.Remove(id); } catch { }
            _veil.Rest();
        }
    }
}
