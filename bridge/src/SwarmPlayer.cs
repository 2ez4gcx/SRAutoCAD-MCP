// SwarmRebuild - the show: a WinForms timer on AutoCAD's main thread moves the cursors a little at each tick and gives
// control back to AutoCAD, so the screen is redrawn between ticks (a loop inside one command would not redraw).
// Where the objects come from, and what makes a finished one appear, is up to the Stage (SwarmStage.cs, SwarmLive.cs).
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
using Autodesk.AutoCAD.Runtime;
using AcApp = Autodesk.AutoCAD.ApplicationServices.Application;
using Document = Autodesk.AutoCAD.ApplicationServices.Document;
using DocumentLock = Autodesk.AutoCAD.ApplicationServices.DocumentLock;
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
        public const double CursorScale = 0.022;

        const double LongestTick = 1.0;    // seconds; a longer gap is a pause (a dialog, a busy AutoCAD)
        const double SmallStep = 0.03;     // seconds
        const double StaysAfter = 1.2;     // seconds the finished board stays
        const double ShortStay = 0.3;      // when more is waiting to be shown

        readonly Document _doc;
        readonly Stage _stage;
        readonly Plan _plan;
        readonly SwarmOptions _opt;
        readonly List<Agent> _agents = new List<Agent>();
        readonly Board _board;
        readonly Sound _sound;
        readonly Timer _timer = new Timer();
        readonly Stopwatch _clock = new Stopwatch();
        readonly IntegerCollection _vps = new IntegerCollection();
        double _last, _show, _after, _paused, _cursorSize;   // _show: seconds of the run without the pauses
        int _drawn;
        bool _busy, _stopped, _stopWanted;

        /// <summary>The stage takes part from here on: the player disposes of it at the end.</summary>
        public Stage Stage { get { return _stage; } }

        public Player(Document doc, Stage stage, Plan plan, Point3d[] starts, double cursorSize, SwarmOptions opt)
        {
            _doc = doc;
            _stage = stage;
            _plan = plan;
            _opt = opt;
            _sound = new Sound(opt.Sound);
            _cursorSize = cursorSize;

            TransientManager tm = TransientManager.CurrentTransientManager;
            try
            {
                var styles = new StyleMap(doc.Database);
                var progress = new Progress(plan.Works);
                for (int a = 0; a < plan.Crew.Count; a++)
                    _agents.Add(new Agent(plan.Crew[a], plan, progress, starts[a], opt.Board, cursorSize, opt.English, doc.Database.Textstyle, styles, tm, _vps));
                if (opt.Board) _board = new Board(stage.Title(opt.English), stage.Name, opt.English, doc.Database.Textstyle, tm, _vps);
            }
            catch
            {
                Clear();
                _timer.Dispose();
                _sound.Dispose();
                throw;
            }
            Current = this;
        }

        public Dictionary<string, object> Progress()
        {
            var r = new Dictionary<string, object>
            {
                { "running", true },
                { "shows", _stage.What },
                { "drawing", SafeName() },
                { "objects_drawn", _drawn },
                { "objects_total", _plan.Items.Count },
                { "elapsed_s", Math.Round(_show, 1) },
                { "expected_s", Math.Round(_plan.Expected, 1) },
                { "crew", _agents.Select(a => (object)new Dictionary<string, object>
                    {
                        { "job", a.Name },
                        { "percent", (int)(a.Share * 100) },
                        { "state", a.Finished ? "done" : a.WaitsFor != null ? "waits for " + a.WaitsFor : "drawing" },
                    }).ToList()
                },
            };
            if (_opt.Path != null) r["source"] = _opt.Path;
            return r;
        }

        public void Start()
        {
            AcApp.DocumentManager.DocumentToBeDestroyed += OnDocumentToBeDestroyed;
            _stage.Watch();
            _timer.Interval = 30;   // ~30 frames per second
            _timer.Tick += OnTick;
            _clock.Start();
            _timer.Start();
        }

        void OnTick(object sender, EventArgs e)
        {
            if (_busy || _stopped) return;
            _busy = true;
            string error = null;
            bool finished = false;
            try
            {
                double now = _clock.Elapsed.TotalSeconds, dt = now - _last;
                _last = now;
                // paused while another drawing is active or AutoCAD keeps this one locked
                DocumentLock hold = AcApp.DocumentManager.MdiActiveDocument == _doc ? TryLock() : null;
                if (hold == null) { _paused += dt; return; }
                using (hold)
                {
                    if (dt > LongestTick) { _paused += dt - LongestTick; dt = LongestTick; }
                    finished = Step(dt);
                }
            }
            catch (System.Exception ex)
            {
                error = ex.Message;
            }
            finally
            {
                _busy = false;
            }
            if (error != null) Stop(true, error);
            else if (_stopWanted) Stop(true);
            else if (finished) Stop(!_agents.All(a => a.Finished));
        }

        // Null when the drawing cannot be locked now: the run goes on afterwards
        DocumentLock TryLock()
        {
            try { return _doc.LockDocument(); }
            catch (Autodesk.AutoCAD.Runtime.Exception) { return null; }
        }

        // One frame; true when all is drawn
        bool Step(double dt)
        {
            var finished = new List<Item>();
            // in small steps, all cursors together: after a long frame (a busy computer) no job starts before its turn
            for (double left = dt; left > 1e-9; left -= SmallStep)
                foreach (Agent a in _agents) a.Advance(Math.Min(left, SmallStep), finished, _stage.Source, _sound);
            bool done = _agents.All(a => a.Finished);
            if (done) _after += dt; else _show += dt;

            if (finished.Count > 0 || _stage.Unsettled)
            {
                _stage.Show(finished.Select(i => i.Id));
                _drawn += finished.Count;
            }
            FollowView();
            foreach (Agent a in _agents) a.Render();
            Gfx.Flush(_doc);
            return _stage.Over || (done && _after >= (_stage.NextWaits ? ShortStay : StaysAfter));
        }

        /// <summary>Ends the run. What is not drawn yet is copied at once, so the drawing is complete.</summary>
        public void Stop(bool cancelled, string error = null)
        {
            if (_stopped) return;
            if (_busy) { _stopWanted = true; return; }   // asked for in the middle of a frame: right after it
            _stopped = true;
            Shutdown();
            Gfx.InFront(_doc, () => Finish(cancelled, error));
        }

        void Finish(bool cancelled, string error)
        {
            int added = _plan.Items.Count - _drawn;
            string warning = null;
            try
            {
                using (_doc.LockDocument())
                {
                    Clear();
                    warning = _stage.Complete();
                    if (_stage.Regen) try { _doc.Editor.Regen(); } catch { }   // another drawing is in front: AutoCAD redraws it later
                    Gfx.Flush(_doc);
                }
                Say(_stage.Ended(_opt.English, cancelled));
            }
            catch (System.Exception ex)
            {
                Bridge.Log("SwarmRebuild, end of the run: " + ex);
                error = error ?? ex.Message;
            }
            finally
            {
                if (error != null) Say((_opt.English ? "error: " : "lỗi: ") + error);
                LastResult = new Dictionary<string, object>
                {
                    { "running", false },
                    { "ended", error != null ? "error" : cancelled ? "stopped" : "finished" },
                    { "shows", _stage.What },
                    { "drawing", SafeName() },
                    { "objects_total", _plan.Items.Count },
                    { "objects_animated", _drawn },
                    { "objects_added_at_once", added },
                    { "hidden_objects_copied", _plan.Rest.Count },
                    { "elapsed_s", Math.Round(_show, 1) },
                    { "expected_s", Math.Round(_plan.Expected, 1) },
                };
                if (_paused >= 1) LastResult["paused_s"] = Math.Round(_paused, 1);
                if (_opt.Path != null) LastResult["source"] = _opt.Path;
                if (warning != null) LastResult["warning"] = warning;
                if (error != null) LastResult["error"] = error;
                _stage.Dispose();
                Current = null;
            }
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
            Clear();
            LastResult = new Dictionary<string, object>
            {
                { "running", false }, { "ended", "drawing closed" }, { "shows", _stage.What },
                { "objects_total", _plan.Items.Count }, { "objects_animated", _drawn },
            };
            if (_opt.Path != null) LastResult["source"] = _opt.Path;
            _stage.Dispose();
            Current = null;
        }

        void Shutdown()
        {
            _timer.Stop();
            _timer.Tick -= OnTick;
            _timer.Dispose();
            _clock.Stop();
            AcApp.DocumentManager.DocumentToBeDestroyed -= OnDocumentToBeDestroyed;
            try { _stage.Unwatch(); } catch { }
            _sound.Dispose();
        }

        // Takes the cursors and the board off the screen
        void Clear()
        {
            foreach (Agent a in _agents) { try { a.Dispose(); } catch { } }
            try { if (_board != null) _board.Dispose(); } catch { }
        }

        // The user zoomed or moved the view: the cursors keep their size on the screen, the board its corner
        void FollowView()
        {
            double height, ratio;
            Point3d center;
            try
            {
                height = Convert.ToDouble(AcApp.GetSystemVariable("VIEWSIZE"));
                center = ((Point3d)AcApp.GetSystemVariable("VIEWCTR")).TransformBy(_doc.Editor.CurrentUserCoordinateSystem);
                ratio = SwarmRun.ScreenRatio();
            }
            catch { return; }
            if (!(height > 0)) return;
            double size = height * CursorScale;
            if (Math.Abs(size - _cursorSize) > _cursorSize * 0.03)
            {
                _cursorSize = size;
                foreach (Agent a in _agents) a.SetSize(size);
            }
            if (_board != null) _board.Update(center, height, ratio, _show + _after, _show, _plan.Expected, _drawn, _plan.Items.Count, _agents);
        }

        void Say(string msg)
        {
            try { _doc.Editor.WriteMessage("\nSwarmRebuild: " + msg + "\n"); } catch { }
        }
    }

    // Makes AutoCAD redraw now (outside a command the screen does not update by itself)
    internal static class Gfx
    {
        static bool _internalOk = true;

        /// <summary>
        /// Does something with a drawing in front: cursors can only be taken off, and objects drawn, in the drawing on the
        /// screen. The one the user looks at comes back afterwards.
        /// </summary>
        public static void InFront(Document doc, Action what)
        {
            Document now = AcApp.DocumentManager.MdiActiveDocument;
            bool away = now != null && now != doc;
            if (away)
            {
                try { AcApp.DocumentManager.MdiActiveDocument = doc; }
                catch (System.Exception ex) { Bridge.Log("SwarmRebuild, bring the drawing to the front: " + ex.Message); }
            }
            try { what(); }
            finally
            {
                if (away) try { AcApp.DocumentManager.MdiActiveDocument = now; } catch { }
            }
        }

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
