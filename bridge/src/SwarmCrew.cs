// SwarmRebuild - the crew: which job an object belongs to (walls, doors, furniture, dimensions...), who does which job,
// and when a job may start (doors wait for the walls, dimensions for what they measure). Each cursor has one job; a
// large job is shared by several cursors, each on its own part of the drawing.
// No AutoCAD types in this file: bridge/tests runs it without AutoCAD.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

namespace AcadMcp.SwarmRebuild
{
    /// <summary>What kind of object it is, when its layer does not say what it is for.</summary>
    public enum Kind { Line, Block, Hatch, Dimension, Text, Table }

    public sealed class Job
    {
        public readonly string Key, Vi, En;
        public readonly int Rgb;
        internal readonly string[] After;      // jobs that come first...
        internal readonly double[] Share;      // ...and how much of each must stand before this one starts

        public Job(string key, string vi, string en, int rgb, params string[] after)
        {
            Key = key; Vi = vi; En = en; Rgb = rgb;
            After = after.Select(a => a.Split(':')[0]).ToArray();
            Share = after.Select(a => double.Parse(a.Split(':')[1], CultureInfo.InvariantCulture)).ToArray();
        }

        public string Name(bool en) { return en ? En : Vi; }
    }

    public static class Jobs
    {
        // In working order: a job only waits for jobs above it (so a crew can never wait in a circle).
        public static readonly Job[] All =
        {
            new Job("sheet", "Khung tên", "Title block", 0x889096),
            new Job("grid", "Lưới trục", "Grid", 0xE5484D),
            new Job("structure", "Kết cấu", "Structure", 0xF76B15, "grid:0.5"),
            new Job("wall", "Tường", "Walls", 0x3E63DD, "grid:0.5"),
            new Job("line", "Nét vẽ", "Linework", 0x8DA4EF, "grid:0.5"),
            new Job("opening", "Cửa, kính", "Doors, windows", 0x12A594, "wall:0.4"),
            new Job("stair", "Cầu thang", "Stairs", 0x8E4EC6, "wall:0.5"),
            new Job("roof", "Mái", "Roof", 0xAD7F58, "wall:0.5"),
            new Job("view", "Mặt đứng, mặt cắt", "Elevations", 0x6E56CF, "grid:0.5"),
            new Job("block", "Khối", "Blocks", 0xC69026, "line:0.3", "wall:0.5"),
            new Job("furniture", "Nội thất, thiết bị", "Furniture", 0x30A46C, "wall:0.6", "line:0.4"),
            new Job("ceiling", "Trần", "Ceiling", 0x0091FF, "wall:0.6"),
            new Job("electric", "Điện", "Electrical", 0xFFB224, "wall:0.6", "line:0.4"),
            new Job("plumbing", "Cấp thoát nước", "Plumbing", 0x00A2C7, "wall:0.6", "line:0.4"),
            new Job("hvac", "Điều hòa, gió", "HVAC", 0x7C66DC, "wall:0.6", "line:0.4"),
            new Job("fire", "PCCC", "Fire protection", 0xDC3B5D, "wall:0.6", "line:0.4"),
            new Job("rebar", "Cốt thép", "Rebar", 0xD6409F, "structure:0.3", "view:0.3"),
            new Job("hatch", "Vật liệu", "Hatches", 0xA18072, "wall:0.6", "structure:0.6", "line:0.5", "view:0.5"),
            new Job("symbol", "Ký hiệu", "Symbols", 0xE93D82, "wall:0.7", "structure:0.6", "line:0.6"),
            new Job("table", "Bảng thống kê", "Schedules", 0x978365, "wall:0.3", "structure:0.3", "line:0.3"),
            new Job("dimension", "Kích thước", "Dimensions", 0x99D52A, "grid:1", "wall:0.8", "structure:0.8", "line:0.7", "opening:0.5"),
            new Job("note", "Ghi chú", "Notes", 0xF5D90A, "wall:0.8", "structure:0.8", "line:0.7", "dimension:0.2"),
        };

        static readonly Dictionary<string, int> ByKey = All.Select((j, i) => new { j.Key, i }).ToDictionary(x => x.Key, x => x.i);

        public static int Index(string key) { return ByKey[key]; }

        // Words of a layer name, whole words ("COT" is a column, "COTTAGE" is not) and long words found anywhere
        // ("NOITHAT" in "KT_NOITHAT01"). The first job with a hit wins.
        static readonly KeyValuePair<string, string[][]>[] Words =
        {
            W("sheet", "TTLB BORDER", "TITLEBLOCK KHUNGTEN KHUNGBANVE KHUNGBV"),
            W("hatch", "PATT HATCH TOVATLIEU", "HATCH VATLIEU"),
            W("grid", "GRID AXIS AXES TRUC LUOI", "LUOITRUC"),
            W("dimension", "DIM DIMS DIMENSION DIMENSIONS", "KICHTHUOC DIMENSION"),
            W("symbol", "SYMB SYMBOL SYMBOLS", "KYHIEU"),
            W("table", "TABLE SCHD", "THONGKE"),
            W("note", "ANNO TEXT TEXTS NOTE NOTES CHU AREA AREAS ROOM ROOMS", "GHICHU"),
            W("rebar", "REBR REBAR THEP STIR", "COTTHEP"),
            W("fire", "FIRE PCCC SPRN ALRM", "CHUACHAY SPRINKLER"),
            W("hvac", "HVAC DUCT DHKK DIFF", "DIEUHOA THONGGIO"),
            W("plumbing", "PIPE PIPES CTN SANR DOMW NUOC", "CAPNUOC THOATNUOC PLUMBING"),
            W("electric", "ELEC LITE LIGHT LIGHTS LIGHTING POWR DIEN DEN CABL COMM", "ELECTRIC CHIEUSANG"),
            W("ceiling", "CLNG CEILING TRAN", "CEILING TRANTHACHCAO"),
            W("stair", "STRS STAIR STAIRS THANG", "CAUTHANG"),
            W("opening", "DOOR DOORS WINDOW WINDOWS WIND GLAZ GLASS OPEN CUA KINH", "CUADI CUASO WINDOW"),
            W("furniture", "FURN FURNITURE CASE FIXT EQPM", "NOITHAT THIETBI FURNITURE DODAC"),
            W("roof", "ROOF MAI", "ROOF"),
            W("wall", "WALL WALLS TUONG VACH", "TUONG"),
            W("structure", "COLS COL COLUMN COLUMNS BEAM BEAMS SLAB CONC FNDN COT DAM MONG", "KETCAU BETONG FOUNDATION COLUMN"),
            W("view", "ELEV SECT DETL SECTION DETAIL", "MATDUNG MATCAT CHITIET ELEVATION"),
        };

        static KeyValuePair<string, string[][]> W(string job, string whole, string part)
        {
            return new KeyValuePair<string, string[][]>(job, new[] { whole.Split(' '), part.Split(' ') });
        }

        /// <summary>The job a layer name stands for, or null ("0", "NET MANH"...).</summary>
        public static string OfLayer(string layer)
        {
            string f = Fold(layer);
            // "kiến trúc" and "cấu trúc" hold the word "trục" once the accents are gone
            foreach (string x in new[] { "KIEN TRUC", "KIENTRUC", "CAU TRUC", "CAUTRUC" })
                if (!f.Contains("KET " + x)) f = f.Replace(x, " ");
            string[] t = f.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
            string joined = string.Concat(t);
            foreach (var w in Words)
            {
                // what a discipline has of its own, notes and equipment too, belongs to it (E-ANNO-TEXT, P-EQPM)
                if (w.Key == "symbol" && Discipline(t) != null) return Discipline(t);
                if (t.Any(x => w.Value[0].Contains(x)) || w.Value[1].Any(joined.Contains)) return w.Key;
            }
            return (t.Length > 1 && t[0] == "S" && t[1].Length > 2 ? "structure" : null);
        }

        static string Discipline(string[] t)
        {
            if (t.Length < 2 || t[1].Length < 3) return null;
            switch (t[0])
            {
                case "E": return "electric";
                case "P": return "plumbing";
                case "M": return "hvac";
                case "F": return "fire";
                default: return null;
            }
        }

        /// <summary>The job (index in All) of an object: what its layer says, then what kind of object it is.</summary>
        public static int Of(string layer, Kind kind)
        {
            string by = OfLayer(layer), key;
            switch (kind)
            {
                case Kind.Dimension: key = "dimension"; break;
                case Kind.Table: key = "table"; break;
                case Kind.Hatch:
                    // a solid dot or arrow belongs to what it is part of; a material is a job of its own
                    key = by == null || by == "wall" || by == "structure" || by == "line" || by == "view" || by == "note" ? "hatch" : by;
                    break;
                case Kind.Text:
                    key = by == "sheet" || by == "grid" || by == "table" || by == "symbol" || by == "electric" || by == "plumbing" ||
                          by == "hvac" || by == "fire" || by == "rebar" ? by : "note";
                    break;
                case Kind.Block:
                    key = by == null ? "block" : by == "note" ? "symbol" : by;
                    break;
                default:
                    key = by ?? "line";
                    break;
            }
            return ByKey[key];
        }

        /// <summary>"Kích thước_01" -> "KICH THUOC 01": no accents, upper case, words apart.</summary>
        internal static string Fold(string s)
        {
            string d = (s ?? "").Replace('đ', 'd').Replace('Đ', 'D').Normalize(NormalizationForm.FormD);
            var sb = new StringBuilder(d.Length);
            foreach (char c in d)
            {
                if (CharUnicodeInfo.GetUnicodeCategory(c) == UnicodeCategory.NonSpacingMark) continue;
                bool digit = char.IsDigit(c), letter = char.IsLetter(c);
                if (sb.Length > 0 && sb[sb.Length - 1] != ' ' && (!(digit || letter) || digit != char.IsDigit(sb[sb.Length - 1]))) sb.Append(' ');
                if (digit || letter) sb.Append(char.ToUpperInvariant(c));
            }
            return sb.ToString().Trim();
        }
    }

    /// <summary>One object to draw, as the crew sees it.</summary>
    public sealed class Work
    {
        public int Job;                    // index in Jobs.All
        public double Weight = 1;          // drawing time is proportional to it
        public double X, Y, EndX, EndY;    // where the cursor starts and ends on it
    }

    /// <summary>A job in the hands of one member: all of it, or one part of the drawing.</summary>
    public sealed class Stint
    {
        public int Job;
        public int No, Of;                 // part No (from 1) of Of
        public List<int> Works = new List<int>();   // indexes in the list of works, in drawing order
        public double Weight;
    }

    public sealed class Member
    {
        public List<Stint> Stints = new List<Stint>();   // one; more only when there are fewer members than jobs
        public double Weight { get { return Stints.Sum(s => s.Weight); } }
    }

    /// <summary>How far each job is: decides when the next ones may start. The same rules plan the run and drive it.</summary>
    public sealed class Progress
    {
        readonly double[] _total = new double[Jobs.All.Length], _done = new double[Jobs.All.Length];

        public Progress(IEnumerable<Work> works) { foreach (Work w in works) _total[w.Job] += w.Weight; }

        public void Add(int job, double weight) { _done[job] += weight; }

        public double Share(int job) { return _total[job] > 0 ? Math.Min(1, _done[job] / _total[job]) : 1; }

        /// <summary>The job this one still waits for, or -1 when it may start.</summary>
        public int WaitsFor(int job)
        {
            Job j = Jobs.All[job];
            for (int i = 0; i < j.After.Length; i++)
            {
                int d = Jobs.Index(j.After[i]);
                if (Share(d) < j.Share[i] - 1e-9) return d;
            }
            return -1;
        }
    }

    public static class Crew
    {
        /// <summary>How long to show new objects when nobody says: a few seconds for a detail, half a minute for a large set.</summary>
        public static double AutoSeconds(int objects) { return Math.Max(Shortest, Math.Min(Longest, 2 + 0.6 * Math.Sqrt(objects))); }

        /// <summary>
        /// How much shorter each of several waiting views is shown (their numbers of objects), so that all of them together
        /// take not much longer than one large one.
        /// </summary>
        public static double Pace(IEnumerable<int> objects) { return Math.Min(1, Longest / Math.Max(1, objects.Sum(n => AutoSeconds(n)))); }

        public static double SceneSeconds(int objects, double pace) { return Math.Max(Shortest, AutoSeconds(objects) * pace); }

        const double Shortest = 3, Longest = 30;

        public const int MaxMembers = 30, MaxAuto = 16;
        const int AutoParts = 4;           // on one job, when nobody asked for a number
        const double AutoWeight = 8;       // work for each, on average
        const int NearestLimit = 4000;     // above this a simple sort is used (speed)

        /// <summary>
        /// Shares the works between members. wanted 0: as many as the drawing keeps busy - one for each job, more on the
        /// large ones. Never more members than works.
        /// </summary>
        public static List<Member> Build(IList<Work> works, int wanted)
        {
            var byJob = new SortedDictionary<int, List<int>>();
            for (int i = 0; i < works.Count; i++)
            {
                List<int> l;
                if (!byJob.TryGetValue(works[i].Job, out l)) byJob[works[i].Job] = l = new List<int>();
                l.Add(i);
            }
            int[] jobs = byJob.Keys.ToArray();
            if (jobs.Length == 0) return new List<Member>();
            double[] weight = jobs.Select(j => byJob[j].Sum(i => works[i].Weight)).ToArray();
            int[] most = jobs.Select(j => byJob[j].Count).ToArray();
            int n = Math.Min(works.Count, wanted > 0 ? Math.Min(MaxMembers, wanted) : Math.Max(jobs.Length, MaxAuto));

            if (n < jobs.Length) return Merge(works, jobs, weight, byJob, n);

            // one each, then help where the whole crew waits the longest
            int[] k = jobs.Select(j => 1).ToArray();
            var steps = new List<int>();
            var length = new List<double> { Length(jobs, weight, k) };
            for (int m = jobs.Length; m < n; m++)
            {
                int best = -1;
                double bestT = double.MaxValue;
                for (int a = 0; a < jobs.Length; a++)
                {
                    if (k[a] >= most[a] || (wanted <= 0 && k[a] >= AutoParts)) continue;
                    k[a]++;
                    double t = Length(jobs, weight, k);
                    k[a]--;
                    if (t < bestT - 1e-9 || (t < bestT + 1e-9 && best >= 0 && weight[a] / k[a] > weight[best] / k[best])) { bestT = t; best = a; }
                }
                if (best < 0) break;
                k[best]++;
                steps.Add(best);
                length.Add(bestT);
            }
            // nobody asked for a number: the smallest crew that is nearly as fast as the largest, with work for each
            if (wanted <= 0)
            {
                double enough = 1.15 * length[length.Count - 1], all = weight.Sum();
                while (steps.Count > 0 && (length[steps.Count - 1] <= enough || (jobs.Length + steps.Count) * AutoWeight > all))
                {
                    k[steps[steps.Count - 1]]--;
                    steps.RemoveAt(steps.Count - 1);
                }
            }

            var crew = new List<Member>();
            for (int a = 0; a < jobs.Length; a++)
                foreach (Stint s in Share(works, jobs[a], byJob[jobs[a]], k[a]))
                    crew.Add(new Member { Stints = { s } });
            return crew;
        }

        // Fewer members than jobs: whole jobs, the heaviest first to the least loaded member, done in working order
        static List<Member> Merge(IList<Work> works, int[] jobs, double[] weight, IDictionary<int, List<int>> byJob, int n)
        {
            var crew = Enumerable.Range(0, n).Select(i => new Member()).ToList();
            foreach (int a in Enumerable.Range(0, jobs.Length).OrderByDescending(a => weight[a]).ThenBy(a => a))
            {
                Member m = crew.OrderBy(x => x.Weight).First();
                m.Stints.AddRange(Share(works, jobs[a], byJob[jobs[a]], 1));
            }
            foreach (Member m in crew) m.Stints.Sort((x, y) => x.Job.CompareTo(y.Job));
            return crew.OrderBy(m => m.Stints[0].Job).ToList();
        }

        // Rough length of the run with k[a] members on job a
        static double Length(int[] jobs, double[] weight, int[] k)
        {
            var start = new double[Jobs.All.Length];
            var dur = new double[Jobs.All.Length];
            double end = 0;
            for (int a = 0; a < jobs.Length; a++)
            {
                Job j = Jobs.All[jobs[a]];
                double t = 0;
                for (int i = 0; i < j.After.Length; i++)
                {
                    int d = Jobs.Index(j.After[i]);
                    if (dur[d] > 0) t = Math.Max(t, start[d] + j.Share[i] * dur[d]);
                }
                start[jobs[a]] = t;
                dur[jobs[a]] = weight[a] / k[a];
                end = Math.Max(end, t + dur[jobs[a]]);
            }
            return end;
        }

        // A job cut into k parts of about the same weight, side by side along the longer way of the job
        static List<Stint> Share(IList<Work> works, int job, List<int> ids, int k)
        {
            double w = ids.Max(i => works[i].X) - ids.Min(i => works[i].X), h = ids.Max(i => works[i].Y) - ids.Min(i => works[i].Y);
            List<int> line = (w >= h ? ids.OrderBy(i => works[i].X).ThenBy(i => works[i].Y) : ids.OrderByDescending(i => works[i].Y).ThenBy(i => works[i].X)).ToList();
            double total = ids.Sum(i => works[i].Weight), seen = 0;
            var parts = new List<Stint>();
            int at = 0;
            for (int p = 0; p < k; p++)
            {
                var s = new Stint { Job = job, No = p + 1, Of = k };
                int leave = k - p - 1;     // at least one work for each part still to come
                while (at < line.Count - leave && (s.Works.Count == 0 || p == k - 1 || seen + works[line[at]].Weight / 2 <= total * (p + 1) / k))
                {
                    seen += works[line[at]].Weight;
                    s.Weight += works[line[at]].Weight;
                    s.Works.Add(line[at++]);
                }
                s.Works = Nearest(works, s.Works);
                parts.Add(s);
            }
            return parts;
        }

        // Like a person: always the nearest object next
        static List<int> Nearest(IList<Work> works, List<int> ids)
        {
            if (ids.Count > NearestLimit || ids.Count < 3) return ids;
            var rest = new List<int>(ids);
            var result = new List<int>(ids.Count);
            double x = works[ids[0]].X, y = works[ids[0]].Y;
            while (rest.Count > 0)
            {
                int bi = 0;
                double bd = double.MaxValue;
                for (int i = 0; i < rest.Count; i++)
                {
                    double dx = works[rest[i]].X - x, dy = works[rest[i]].Y - y, d = dx * dx + dy * dy;
                    if (d < bd) { bd = d; bi = i; }
                }
                Work w = works[rest[bi]];
                result.Add(rest[bi]);
                x = w.EndX; y = w.EndY;
                rest[bi] = rest[rest.Count - 1];
                rest.RemoveAt(rest.Count - 1);
            }
            return result;
        }

        /// <summary>How long the run takes, in units of weight, with the waits between the jobs. Throws when the crew would wait for ever.</summary>
        public static double Duration(IList<Work> works, List<Member> crew)
        {
            var progress = new Progress(works);
            int n = crew.Count;
            var stint = new int[n];
            var next = new int[n];
            var busy = new bool[n];
            var until = new double[n];
            double now = 0;
            while (true)
            {
                bool left = false;
                for (int m = 0; m < n; m++)
                {
                    if (busy[m]) continue;
                    while (stint[m] < crew[m].Stints.Count && next[m] >= crew[m].Stints[stint[m]].Works.Count) { stint[m]++; next[m] = 0; }
                    if (stint[m] >= crew[m].Stints.Count) continue;
                    left = true;
                    Stint s = crew[m].Stints[stint[m]];
                    if (progress.WaitsFor(s.Job) >= 0) continue;
                    busy[m] = true;
                    until[m] = now + works[s.Works[next[m]]].Weight;
                }
                int first = -1;
                for (int m = 0; m < n; m++) if (busy[m] && (first < 0 || until[m] < until[first])) first = m;
                if (first < 0)
                {
                    if (left) throw new InvalidOperationException("the crew waits in a circle");
                    return now;
                }
                now = until[first];
                busy[first] = false;
                Work w = works[crew[first].Stints[stint[first]].Works[next[first]++]];
                progress.Add(w.Job, w.Weight);
            }
        }
    }
}
