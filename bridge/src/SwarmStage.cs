// SwarmRebuild - where the objects of a show come from and what makes a finished one appear. CopyStage: from another
// drawing (swarm_rebuild). LiveStage (SwarmLive.cs): objects the drawing tools have just made in the open drawing.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Runtime;
using Document = Autodesk.AutoCAD.ApplicationServices.Document;

namespace AcadMcp.SwarmRebuild
{
    internal abstract class Stage : IDisposable
    {
        /// <summary>The database the strokes are read from.</summary>
        public abstract Database Source { get; }
        /// <summary>For swarm_status: what is being shown.</summary>
        public abstract string What { get; }
        /// <summary>First line of the board: what it is, so that nobody takes the show for something else.</summary>
        public abstract string Title(bool en);
        /// <summary>Second line of the board.</summary>
        public abstract string Name { get; }
        /// <summary>Said at the command line at the end.</summary>
        public abstract string Ended(bool en, bool cancelled);

        /// <summary>Makes finished objects appear. In a tick, the document locked.</summary>
        public abstract void Show(IEnumerable<ObjectId> finished);
        /// <summary>Show is wanted at the next tick even if nothing is finished then.</summary>
        public virtual bool Unsettled { get { return false; } }
        /// <summary>The end: everything appears. Returns a warning or null.</summary>
        public abstract string Complete();
        /// <summary>Whether AutoCAD has to draw the whole again after that (one more Undo step).</summary>
        public virtual bool Regen { get { return true; } }

        /// <summary>The show has lost its place (another layout is on the screen): end it now.</summary>
        public virtual bool Over { get { return false; } }
        /// <summary>More is waiting to be shown: do not linger.</summary>
        public virtual bool NextWaits { get { return false; } }

        public virtual void Watch() { }
        public virtual void Unwatch() { }
        public virtual void Dispose() { }
    }

    /// <summary>
    /// Another drawing, read into a side database. A finished object is copied into the open drawing at once, so that it
    /// stays on the screen; at the end these copies are replaced by one copy of the whole, which keeps what holds objects
    /// together (hatches and dimensions tied to their lines, fields, groups, what lies over what).
    /// </summary>
    internal sealed class CopyStage : Stage
    {
        static readonly RXClass HatchClass = RXObject.GetClass(typeof(Hatch));

        readonly Document _doc;
        readonly Database _src;
        readonly Plan _plan;
        readonly string _path;
        readonly ObjectId _destMs;
        readonly Dictionary<ObjectId, ObjectId> _copies = new Dictionary<ObjectId, ObjectId>();   // source -> copy
        readonly HashSet<ObjectId> _mine = new HashSet<ObjectId>();                                // the copies
        bool _own, _edited;
        string _orderError;

        public CopyStage(Document doc, Database src, Plan plan, string path)
        {
            _doc = doc;
            _src = src;
            _plan = plan;
            _path = path;
            _destMs = SymbolUtilityServices.GetBlockModelSpaceId(doc.Database);
        }

        public override Database Source { get { return _src; } }
        public override string What { get { return "a drawing rebuilt from its file"; } }
        public override string Name { get { return Path.GetFileName(_path); } }
        public override string Title(bool en) { return en ? "REBUILDING THE DRAWING" : "DỰNG LẠI BẢN VẼ"; }

        public override string Ended(bool en, bool cancelled)
        {
            return en ? (cancelled ? "stopped, the rest was added: the drawing is complete." : "done.")
                      : (cancelled ? "đã dừng, phần còn lại đã được thêm đủ vào bản vẽ." : "dựng xong.");
        }

        public override void Show(IEnumerable<ObjectId> finished) { Copy(finished, false); }

        public override void Watch()
        {
            _doc.Database.ObjectModified += OnObjectChanged;
            _doc.Database.ObjectErased += OnObjectErased;
        }

        public override void Unwatch()
        {
            _doc.Database.ObjectModified -= OnObjectChanged;
            _doc.Database.ObjectErased -= OnObjectErased;
        }

        public override void Dispose() { _src.Dispose(); }

        // Somebody changes a copy during the run: it is theirs from then on, the copies are not replaced at the end
        void OnObjectChanged(object sender, ObjectEventArgs e)
        {
            if (!_own && !_edited && _mine.Contains(e.DBObject.ObjectId)) _edited = true;
        }

        void OnObjectErased(object sender, ObjectErasedEventArgs e)
        {
            if (!_own && !_edited && _mine.Contains(e.DBObject.ObjectId)) _edited = true;
        }

        // Copies objects of the source into the model space of the open drawing; their layers, blocks, text and dimension
        // styles come along. Returns source -> copy.
        Dictionary<ObjectId, ObjectId> Copy(IEnumerable<ObjectId> what, bool exact)
        {
            var made = new Dictionary<ObjectId, ObjectId>();
            var ids = new ObjectIdCollection();
            foreach (ObjectId id in what) ids.Add(id);   // its constructor takes no empty array
            if (ids.Count == 0) return made;
            _own = true;
            try
            {
                var map = new IdMapping();
                _src.WblockCloneObjects(ids, _destMs, map, DuplicateRecordCloning.Ignore, false);
                foreach (ObjectId id in ids)
                {
                    if (!map.Contains(id)) continue;
                    IdPair pair = map[id];
                    if (pair.IsCloned) made[id] = pair.Value;
                }

                // Outside a command AutoCAD does not draw the new objects by itself (they would all appear at the final
                // Regen): mark them so that they are drawn now.
                using (Transaction tr = _doc.TransactionManager.StartTransaction())
                {
                    var hatches = new ObjectIdCollection();
                    foreach (var p in made)
                    {
                        var ent = tr.GetObject(p.Value, OpenMode.ForWrite, false, true) as Entity;
                        if (ent != null) ent.RecordGraphicsModified(true);
                        if (p.Key.ObjectClass.IsDerivedFrom(HatchClass)) hatches.Add(p.Value);
                    }
                    if (exact)
                    {
                        try { Order(tr, made); }
                        catch (System.Exception ex) { _orderError = ex.Message; }
                    }
                    else if (hatches.Count > 0) DrawOrder(tr, _destMs).MoveToBottom(hatches);   // not over the lines, for now
                    _doc.TransactionManager.QueueForGraphicsFlush();
                    tr.Commit();
                }
            }
            finally
            {
                _own = false;
            }
            if (!exact)
                foreach (var p in made) { _copies[p.Key] = p.Value; _mine.Add(p.Value); }
            return made;
        }

        static DrawOrderTable DrawOrder(Transaction tr, ObjectId space)
        {
            var btr = (BlockTableRecord)tr.GetObject(space, OpenMode.ForRead);
            return (DrawOrderTable)tr.GetObject(btr.DrawOrderTableId, OpenMode.ForWrite);
        }

        // What lies over what, as in the source
        void Order(Transaction tr, Dictionary<ObjectId, ObjectId> made)
        {
            var order = new ObjectIdCollection();
            using (Transaction st = _src.TransactionManager.StartTransaction())
            {
                var ms = (BlockTableRecord)st.GetObject(SymbolUtilityServices.GetBlockModelSpaceId(_src), OpenMode.ForRead);
                var table = (DrawOrderTable)st.GetObject(ms.DrawOrderTableId, OpenMode.ForRead);
                ObjectId to;
                foreach (ObjectId id in table.GetFullDrawOrder(0)) if (made.TryGetValue(id, out to)) order.Add(to);
                st.Commit();
            }
            if (order.Count > 1) DrawOrder(tr, _destMs).SetRelativeDrawOrder(order);
        }

        // The end: one exact copy of everything instead of the copies made on the way, which knew nothing of each other
        public override string Complete()
        {
            IEnumerable<ObjectId> all = _plan.Items.Select(i => i.Id).Concat(_plan.Rest.Cast<ObjectId>());
            if (_edited)
            {
                Copy(all.Where(id => !_copies.ContainsKey(id)), false);
                return "Objects were changed during the run: they are kept as they are now, and hatches, dimensions and fields may have " +
                       "lost their link to other objects.";
            }
            var made = new Dictionary<ObjectId, ObjectId>();
            try
            {
                made = Copy(all, true);
                Erase(_mine);
            }
            catch (System.Exception ex)
            {
                Erase(made.Values);   // never both
                Copy(all.Where(id => !_copies.ContainsKey(id)), false);
                return "The objects were copied one by one (" + ex.Message + "): hatches, dimensions and fields may have lost their link to other objects.";
            }
            try { Groups(made); }
            catch (System.Exception ex) { return "The groups of the source were not all copied (" + ex.Message + ")."; }
            return _orderError == null ? null : "What lies over what may differ from the source (" + _orderError + ").";
        }

        // All or none
        void Erase(IEnumerable<ObjectId> ids)
        {
            using (Transaction tr = _doc.TransactionManager.StartTransaction())
            {
                foreach (ObjectId id in ids)
                    if (!id.IsErased) tr.GetObject(id, OpenMode.ForWrite, false, true).Erase();
                tr.Commit();
            }
        }

        void Groups(Dictionary<ObjectId, ObjectId> made)
        {
            using (Transaction st = _src.TransactionManager.StartTransaction())
            using (Transaction tr = _doc.TransactionManager.StartTransaction())
            {
                var from = (DBDictionary)st.GetObject(_src.GroupDictionaryId, OpenMode.ForRead);
                var to = (DBDictionary)tr.GetObject(_doc.Database.GroupDictionaryId, OpenMode.ForRead);
                foreach (DBDictionaryEntry en in from)
                {
                    var g = st.GetObject(en.Value, OpenMode.ForRead) as Group;
                    if (g == null) continue;
                    ObjectId[] ids = g.GetAllEntityIds().Where(made.ContainsKey).Select(i => made[i]).ToArray();
                    if (ids.Length < 2) continue;
                    if (!to.IsWriteEnabled) to.UpgradeOpen();
                    var copy = new Group(g.Description, g.Selectable);
                    to.SetAt(g.IsAnonymous || to.Contains(en.Key) ? "*" : en.Key, copy);
                    tr.AddNewlyCreatedDBObject(copy, true);
                    copy.Append(new ObjectIdCollection(ids));
                }
                tr.Commit();
                st.Commit();
            }
        }
    }
}
