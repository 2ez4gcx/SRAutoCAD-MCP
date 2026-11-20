// SwarmRebuild - the show: a WinForms timer on AutoCAD's main thread moves the cursors a little at each tick and gives
// control back to AutoCAD, so the screen is redrawn between ticks (a loop inside one command would not redraw).
// A finished object is copied for real from the source database into the open drawing.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Media;
using System.Reflection;
using System.Runtime.CompilerServices;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;
using AcApp = Autodesk.AutoCAD.ApplicationServices.Application;
using Document = Autodesk.AutoCAD.ApplicationServices.Document;
using DocumentCollectionEventArgs = Autodesk.AutoCAD.ApplicationServices.DocumentCollectionEventArgs;
using TransientManager = Autodesk.AutoCAD.GraphicsInterface.TransientManager;
using Timer = System.Windows.Forms.Timer;

namespace AcadMcp.SwarmRebuild
{
    internal sealed class Player
    {
        public static Player Current { get; private set; }

        /// <summary>How the last run ended (for swarm_status after the end).</summary>
        public static Dictionary<string, object> LastResult { get; private set; }

        // Cursor size = this share of the view height (kept the same on screen when the user zooms)
        public const double CursorScale = 0.012;

        static readonly int[] Palette = { 1, 3, 5, 30, 6, 4, 2, 140, 210, 40, 92, 150 };

        readonly Document _doc;
        readonly Database _src;
        readonly Plan _plan;
        readonly ObjectId _destMs;
        readonly List<Agent> _agents = new List<Agent>();
        readonly Sound _sound;
        readonly Timer _timer = new Timer();
        readonly Stopwatch _clock = new Stopwatch();
        readonly IntegerCollection _vps = new IntegerCollection();
        readonly string _source;
        readonly double _seconds;
        double _last, _cursorSize;
        int _phase, _drawn;
        bool _busy, _stopped;

        public Player(Document doc, Database src, Plan plan, Point3d[] starts, double cursorSize, bool sound,
                      string source, double seconds)
        {
            _doc = doc;
            _src = src;
            _plan = plan;
            _destMs = SymbolUtilityServices.GetBlockModelSpaceId(doc.Database);
            _sound = new Sound(sound);
            _cursorSize = cursorSize;
            _source = source;
            _seconds = seconds;

            var styles = new StyleMap(doc.Database);
            TransientManager tm = TransientManager.CurrentTransientManager;
            for (int a = 0; a < plan.AgentCount; a++)
            {
                _agents.Add(new Agent(plan.Queues[a], Palette[a % Palette.Length], starts[a],
                                      cursorSize, plan.Unit, doc.Database.Textstyle, styles, tm, _vps));
            }
            Current = this;
        }

        public Document Doc { get { return _doc; } }

        public Dictionary<string, object> Progress()
        {
            return new Dictionary<string, object>
            {
                { "running", true },
                { "source", _source },
                { "drawing", _doc.Name },
                { "phase", _phase < Plan.PhaseCount ? new[] { "grids", "main", "annotation" }[_phase] : "finishing" },
                { "objects_drawn", _drawn },
                { "objects_total", _plan.Total },
                { "elapsed_s", Math.Round(_clock.Elapsed.TotalSeconds, 1) },
                { "target_s", _seconds },
                { "agents", _plan.AgentCount },
            };
        }

        public void Start()
        {
            AcApp.DocumentManager.DocumentToBeDestroyed += OnDocumentToBeDestroyed;
            _timer.Interval = 30;   // ~30 frames per second
            _timer.Tick += OnTick;
            _clock.Start();
            _timer.Start();
        }

        void OnTick(object sender, EventArgs e)
        {
            if (_busy || _stopped) return;
            if (AcApp.DocumentManager.MdiActiveDocument != _doc)
            {
                _last = _clock.Elapsed.TotalSeconds;   // paused while another drawing is active
                return;
            }

            _busy = true;
            try
            {
                double now = _clock.Elapsed.TotalSeconds;
                double dt = Math.Min(now - _last, 0.1);
                _last = now;

                var finished = new List<Item>();
                bool phaseDone = true;
                foreach (Agent a in _agents)
                {
                    a.Advance(dt, _phase, finished, _src, _sound);
                    if (!a.IsIdle(_phase)) phaseDone = false;
                }

                using (_doc.LockDocument())
                {
                    if (finished.Count > 0)
                    {
                        CloneItems(finished);
                        _drawn += finished.Count;
                    }
                    FollowZoom();
                    foreach (Agent a in _agents) a.Render();
                    Gfx.Flush(_doc);
                }

                if (phaseDone)
                {
                    _phase++;
                    if (_phase >= Plan.PhaseCount) Stop(false);
                }
            }
            catch (System.Exception ex)
            {
                TryWrite("\nSwarmRebuild: " + ex.Message);
                Stop(true, ex.Message);
            }
            finally
            {
                _busy = false;
            }
        }

        /// <summary>Stops the run. The objects not drawn yet are copied at once, so the drawing is complete.</summary>
        public int Stop(bool cancelled, string error = null)
        {
            if (_stopped) return 0;
            _stopped = true;
            Shutdown();
            int added = 0;
            try
            {
                using (_doc.LockDocument())
                {
                    var left = new List<Item>();
                    foreach (Agent a in _agents) a.CollectUnfinished(left);
                    foreach (Agent a in _agents) a.Dispose();
                    CloneItems(left);
                    CloneIds(_plan.Rest, null);
                    added = left.Count;
                    _doc.Editor.Regen();
                }
                TryWrite(cancelled ? "\nSwarmRebuild: đã dừng, phần còn lại đã được thêm đủ vào bản vẽ."
                                   : "\nSwarmRebuild: dựng xong.");
            }
            catch (System.Exception ex)
            {
                error = error ?? ex.Message;
                TryWrite("\nSwarmRebuild: lỗi khi kết thúc: " + ex.Message);
            }
            finally
            {
                LastResult = new Dictionary<string, object>
                {
                    { "running", false },
                    { "ended", error != null ? "error" : cancelled ? "stopped" : "finished" },
                    { "source", _source },
                    { "drawing", SafeName() },
                    { "objects_total", _plan.Total },
                    { "objects_animated", _drawn },
                    { "objects_added_at_once", added },
                    { "hidden_objects_copied", _plan.Rest.Count },
                    { "elapsed_s", Math.Round(_clock.Elapsed.TotalSeconds, 1) },
                    { "target_s", _seconds },
                };
                if (error != null) LastResult["error"] = error;
                _src.Dispose();
                Current = null;
            }
            return added;
        }

        string SafeName()
        {
            try { return _doc.Name; } catch { return null; }
        }

        // The target drawing is closed during the run: drop everything, do not touch it any more
        void OnDocumentToBeDestroyed(object sender, DocumentCollectionEventArgs e)
        {
            if (e.Document != _doc || _stopped) return;
            _stopped = true;
            Shutdown();
            try { foreach (Agent a in _agents) a.Dispose(); } catch { }
            LastResult = new Dictionary<string, object>
            {
                { "running", false }, { "ended", "drawing closed" }, { "source", _source },
                { "objects_total", _plan.Total }, { "objects_animated", _drawn },
            };
            _src.Dispose();
            Current = null;
        }

        void Shutdown()
        {
            _timer.Stop();
            _timer.Tick -= OnTick;
            _timer.Dispose();
            _clock.Stop();
            AcApp.DocumentManager.DocumentToBeDestroyed -= OnDocumentToBeDestroyed;
            _sound.Dispose();
        }

        // The user zoomed: resize the cursors so that they keep their size on screen
        void FollowZoom()
        {
            double size;
            try { size = Convert.ToDouble(AcApp.GetSystemVariable("VIEWSIZE")) * CursorScale; }
            catch { return; }
            if (!(size > 0) || Math.Abs(size - _cursorSize) <= _cursorSize * 0.03) return;
            _cursorSize = size;
            foreach (Agent a in _agents) a.SetSize(size);
        }

        void CloneItems(List<Item> items)
        {
            var ids = new ObjectIdCollection();
            foreach (Item it in items) ids.Add(it.Id);
            CloneIds(ids, items);
        }

        // Copies real objects from the source into the model space of the open drawing; their layers, blocks, text and
        // dimension styles come along.
        void CloneIds(ObjectIdCollection ids, List<Item> items)
        {
            if (ids.Count == 0) return;
            var srcIds = new HashSet<ObjectId>();
            foreach (ObjectId id in ids) srcIds.Add(id);

            var map = new IdMapping();
            _src.WblockCloneObjects(ids, _destMs, map, DuplicateRecordCloning.Ignore, false);

            var hatchSrc = items == null
                ? new HashSet<ObjectId>()
                : new HashSet<ObjectId>(items.Where(i => i.IsHatch).Select(i => i.Id));
            var created = new List<ObjectId>();
            var hatchDest = new ObjectIdCollection();
            foreach (IdPair pair in map)
            {
                if (!pair.IsCloned || !srcIds.Contains(pair.Key)) continue;
                created.Add(pair.Value);
                if (hatchSrc.Contains(pair.Key)) hatchDest.Add(pair.Value);
            }

            // Outside a command AutoCAD does not draw the new objects by itself (they would all appear at the final
            // Regen): mark them so that they are drawn now.
            using (Transaction tr = _doc.TransactionManager.StartTransaction())
            {
                foreach (ObjectId id in created)
                {
                    var ent = tr.GetObject(id, OpenMode.ForWrite, false, true) as Entity;
                    if (ent != null) ent.RecordGraphicsModified(true);
                }

                // Hatches go to the bottom so that they do not cover the lines
                if (hatchDest.Count > 0)
                {
                    var ms = (BlockTableRecord)tr.GetObject(_destMs, OpenMode.ForRead);
                    var dot = (DrawOrderTable)tr.GetObject(ms.DrawOrderTableId, OpenMode.ForWrite);
                    dot.MoveToBottom(hatchDest);
                }

                _doc.TransactionManager.QueueForGraphicsFlush();
                tr.Commit();
            }
        }

        void TryWrite(string msg)
        {
            try { _doc.Editor.WriteMessage(msg); } catch { }
        }
    }

    // Makes AutoCAD redraw now (outside a command the screen does not update by itself)
    internal static class Gfx
    {
        static bool _internalOk = true;

        public static void Flush(Document doc)
        {
            try { doc.TransactionManager.FlushGraphics(); } catch { }
            try { doc.Editor.UpdateScreen(); } catch { }
            if (!_internalOk) return;
            try { InternalFlush(); }
            catch { _internalOk = false; }
        }

        // Undocumented function: in its own method so that a missing one is just skipped
        [MethodImpl(MethodImplOptions.NoInlining)]
        static void InternalFlush()
        {
            Autodesk.AutoCAD.Internal.Utils.FlushGraphics();
        }
    }

    // Click / key sounds: files in the "sounds" folder beside the DLL; silent without them.
    // SoundPlayer plays one sound at a time (a new one cuts the old one): enough for short clicks.
    internal sealed class Sound : IDisposable
    {
        readonly SoundPlayer _click, _key;
        readonly Stopwatch _since = Stopwatch.StartNew();
        const long MinGapMs = 60;

        public Sound(bool enabled)
        {
            if (!enabled) return;
            string dir = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? "", "sounds");
            _click = Load(Path.Combine(dir, "click.wav"));
            _key = Load(Path.Combine(dir, "key.wav"));
        }

        public void Click() { Play(_click); }
        public void Key() { Play(_key); }

        void Play(SoundPlayer p)
        {
            if (p == null || _since.ElapsedMilliseconds < MinGapMs) return;
            _since.Restart();
            try { p.Play(); } catch { }
        }

        static SoundPlayer Load(string path)
        {
            if (!File.Exists(path)) return null;
            try
            {
                var p = new SoundPlayer(path);
                p.Load();
                return p;
            }
            catch { return null; }
        }

        public void Dispose()
        {
            if (_click != null) _click.Dispose();
            if (_key != null) _key.Dispose();
        }
    }
}
