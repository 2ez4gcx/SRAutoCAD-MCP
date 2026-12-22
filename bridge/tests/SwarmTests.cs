// Tests of the crew of SwarmRebuild, without AutoCAD: npm run test:swarm (mcpb).
using System;
using System.Collections.Generic;
using System.Linq;
using AcadMcp.SwarmRebuild;

static class SwarmTests
{
    static int _passed, _failed;

    static void Check(string name, bool ok, string more = "")
    {
        if (ok) { _passed++; return; }
        _failed++;
        Console.WriteLine("FAIL " + name + (more == "" ? "" : ": " + more));
    }

    static string Key(string layer, Kind kind) { return Jobs.All[Jobs.Of(layer, kind)].Key; }

    static Work W(string job, double weight, double x, double y)
    {
        return new Work { Job = Jobs.Index(job), Weight = weight, X = x, Y = y, EndX = x + 1, EndY = y };
    }

    static void Layers()
    {
        var want = new[]
        {
            // the layers of AutoCAD MCP
            "S-GRID|Line|grid", "S-GRID-IDEN|Text|grid", "S-COLS|Line|structure", "S-COLS-PATT|Hatch|hatch", "S-BEAM|Line|structure",
            "S-REBR|Line|rebar", "S-REBR-STIR|Line|rebar", "S-REBR|Hatch|rebar", "S-ANNO-TEXT|Text|note", "S-ANNO-DIMS|Dimension|dimension",
            "A-WALL|Line|wall", "A-WALL-PATT|Hatch|hatch", "A-DOOR|Line|opening", "A-GLAZ|Line|opening", "A-FLOR-STRS|Line|stair",
            "A-FLOR-LEVL|Line|line", "A-FLOR-FIXT|Block|furniture", "A-FURN|Block|furniture", "A-FLOR-CASE|Block|furniture", "A-CLNG|Line|ceiling",
            "E-LITE|Block|electric", "E-ANNO-TEXT|Text|electric", "E-POWR-EQPM|Block|electric", "P-EQPM|Block|plumbing", "P-DOMW-CWTR|Line|plumbing",
            "M-EQPM|Block|hvac", "M-ANNO-TEXT|Text|hvac", "F-SPRN-HEAD|Block|fire", "F-EQPM|Block|fire", "A-ROOF|Line|roof", "A-ELEV|Line|view",
            "A-DETL-PATT|Hatch|hatch", "A-ANNO-ROOM|Text|note", "A-AREA|Line|note", "A-ANNO-SYMB|Line|symbol", "A-ANNO-NOTE|Block|symbol", "A-ANNO-TTLB|Text|sheet",
            // Vietnamese and other names
            "Trục|Line|grid", "LUOI TRUC|Line|grid", "KT-Kiến trúc|Line|line", "KIENTRUC_TUONG|Line|wall", "KẾT CẤU|Line|structure", "KET CAU TRUC|Line|grid",
            "Tường 220|Line|wall", "TUONG110|Line|wall", "Cột|Line|structure", "COTTAGE|Line|line", "Cửa đi|Block|opening", "NOI_THAT01|Block|furniture",
            "Kích thước_01|Line|dimension", "Ghi chú|Text|note", "KHUNG TEN|Line|sheet", "Khung dầm|Line|structure", "Trần thạch cao|Line|ceiling",
            "Cầu thang|Line|stair", "CAP NUOC|Line|plumbing", "ĐIỆN CHIẾU SÁNG|Block|electric", "Thép|Line|rebar", "DIMMER|Line|line", "TEXTURE|Line|line",
            // no help from the layer: the kind of object says it
            "0|Line|line", "0|Block|block", "0|Hatch|hatch", "0|Text|note", "0|Dimension|dimension", "0|Table|table", "|Line|line", "1|Line|line",
        };
        foreach (string s in want)
        {
            string[] p = s.Split('|');
            string got = Key(p[0], (Kind)Enum.Parse(typeof(Kind), p[1]));
            Check("layer " + p[0] + " " + p[1], got == p[2], got + ", not " + p[2]);
        }
        Check("a null layer", Key(null, Kind.Line) == "line");
    }

    static void Order()
    {
        for (int i = 0; i < Jobs.All.Length; i++)
        {
            Job j = Jobs.All[i];
            // a job waits only for jobs above it
            for (int a = 0; a < 40; a++)
            {
                var one = new List<Work> { new Work { Job = i }, new Work { Job = a % Jobs.All.Length } };
                int d = new Progress(one).WaitsFor(i);
                Check(j.Key + " waits only for earlier jobs", d < i, d + "");
            }
        }
        Check("each job has its own colour", Jobs.All.Select(j => j.Rgb).Distinct().Count() == Jobs.All.Length);
        Check("a name leaves room for its number on the board", Jobs.All.All(j => j.Vi.Length <= 18 && j.En.Length <= 18));
        Check("each job has its own key", Jobs.All.Select(j => j.Key).Distinct().Count() == Jobs.All.Length);
        var p = new Progress(new[] { W("wall", 10, 0, 0), W("opening", 1, 0, 0) });
        Check("doors wait for the walls", p.WaitsFor(Jobs.Index("opening")) == Jobs.Index("wall"));
        p.Add(Jobs.Index("wall"), 4);
        Check("doors start when 40 % of the walls stand", p.WaitsFor(Jobs.Index("opening")) == -1);
        Check("dimensions still wait", p.WaitsFor(Jobs.Index("dimension")) == Jobs.Index("wall"));
    }

    static List<Work> House()
    {
        var l = new List<Work>();
        for (int i = 0; i < 12; i++) l.Add(W("grid", 1, i * 100, 0));
        for (int i = 0; i < 60; i++) l.Add(W("wall", 2, (i % 10) * 100, (i / 10) * 100));
        for (int i = 0; i < 12; i++) l.Add(W("opening", 2, i * 90, 200));
        for (int i = 0; i < 25; i++) l.Add(W("furniture", 4, i * 40, 300));
        for (int i = 0; i < 40; i++) l.Add(W("dimension", 2.5, i * 25, -50));
        for (int i = 0; i < 30; i++) l.Add(W("note", 1.5, i * 33, 150));
        return l;
    }

    static void People()
    {
        List<Work> house = House();
        List<Member> auto = Crew.Build(house, 0);
        Check("one job each", auto.All(m => m.Stints.Count == 1));
        Check("every job has somebody", auto.Select(m => m.Stints[0].Job).Distinct().Count() == 6);
        Check("the crew is not a crowd", auto.Count >= 6 && auto.Count <= Crew.MaxAuto, auto.Count + "");
        Check("the large job gets help", auto.Count(m => m.Stints[0].Job == Jobs.Index("wall")) > 1);
        double alone = Crew.Duration(house, Crew.Build(house, 1)), team = Crew.Duration(house, auto);
        Check("alone: the whole weight", Math.Abs(alone - house.Sum(w => w.Weight)) < 1e-6, alone + "");
        Check("the team is much faster", team < alone / 3, team + " of " + alone + " with " + auto.Count);
        Check("a small drawing gets a small crew", Crew.Build(house.Where(w => w.Job == Jobs.Index("wall")).Take(4).ToList(), 0).Count <= 2);
        var parts = auto.Where(m => m.Stints[0].Job == Jobs.Index("wall")).Select(m => m.Stints[0]).ToList();
        Check("parts are numbered", parts.Select(s => s.No).SequenceEqual(Enumerable.Range(1, parts.Count)) && parts.All(s => s.Of == parts.Count));
        for (int i = 1; i < parts.Count; i++)
            Check("parts lie side by side", parts[i - 1].Works.Max(w => house[w].X) <= parts[i].Works.Min(w => house[w].X) + 1e-9);

        List<Member> few = Crew.Build(house, 3);
        Check("three members share six jobs", few.Count == 3 && few.Sum(m => m.Stints.Count) == 6);
        Check("in working order", few.All(m => m.Stints.Select(s => s.Job).SequenceEqual(m.Stints.Select(s => s.Job).OrderBy(j => j))));
        Check("no more members than works", Crew.Build(house.Take(4).ToList(), 30).Count == 4);
        var one = Enumerable.Range(0, 300).Select(i => W("electric", 2, i, 0)).ToList();
        Check("one job alone: four cursors, thirty when asked for", Crew.Build(one, 0).Count == 4 && Crew.Build(one, 30).Count == 30, Crew.Build(one, 0).Count + "");
        Check("nothing to do", Crew.Build(new List<Work>(), 5).Count == 0 && Crew.Duration(new List<Work>(), new List<Member>()) == 0);
        Check("never more than thirty", Crew.Build(house, 99).Count <= Crew.MaxMembers);
    }

    static void Random()
    {
        var r = new Random(11);
        int bad = 0, runs = 3000;
        string first = "";
        for (int k = 0; k < runs; k++)
        {
            int jobs = r.Next(1, Jobs.All.Length + 1), n = r.Next(1, 120), wanted = r.Next(0, 31);
            var some = Enumerable.Range(0, Jobs.All.Length).OrderBy(x => r.Next()).Take(jobs).ToArray();
            var works = Enumerable.Range(0, n).Select(i => new Work
            {
                Job = some[r.Next(jobs)], Weight = 1 + r.NextDouble() * 6, X = r.Next(1000), Y = r.Next(500), EndX = r.Next(1000), EndY = r.Next(500),
            }).ToList();
            string why = null;
            try
            {
                List<Member> crew = Crew.Build(works, wanted);
                int present = works.Select(w => w.Job).Distinct().Count();
                List<int> all = crew.SelectMany(m => m.Stints).SelectMany(s => s.Works).OrderBy(x => x).ToList();
                double total = works.Sum(w => w.Weight), t = Crew.Duration(works, crew);
                if (!all.SequenceEqual(Enumerable.Range(0, n))) why = "a work is missing or done twice";
                else if (crew.Any(m => m.Stints.Count == 0 || m.Stints.Any(s => s.Works.Count == 0 || s.Works.Any(w => works[w].Job != s.Job)))) why = "an empty or mixed stint";
                else if (wanted > 0 && crew.Count > wanted) why = "too many members";
                else if ((wanted == 0 || wanted >= present) && crew.Any(m => m.Stints.Count != 1)) why = "two jobs in one hand";
                else if (Math.Abs(crew.Sum(m => m.Weight) - total) > 1e-6) why = "weights do not add up";
                else if (t < total / crew.Count - 1e-6 || t > total + 1e-6) why = "duration " + t + " of " + total;
            }
            catch (Exception e) { why = e.Message; }
            if (why != null) { bad++; if (first == "") first = "run " + k + ": " + why; }
        }
        Check(runs + " random crews", bad == 0, bad + " bad, " + first);

        // a large drawing: planning stays quick
        var big = Enumerable.Range(0, 20000).Select(i => new Work { Job = i % 7 + 1, Weight = 1 + i % 5, X = r.Next(100000), Y = r.Next(80000) }).ToList();
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Crew.Duration(big, Crew.Build(big, 20));
        Check("20000 objects planned in a second", clock.ElapsedMilliseconds < 1500, clock.ElapsedMilliseconds + " ms");
    }

    // how long new objects are shown
    static void Seconds()
    {
        Check("a detail takes a few seconds", Crew.AutoSeconds(1) == 3 && Crew.AutoSeconds(40) < 7);
        Check("a large plan takes half a minute at most", Crew.AutoSeconds(20000) == 30);
        Check("more objects never take less", Enumerable.Range(1, 5000).All(n => Crew.AutoSeconds(n) >= Crew.AutoSeconds(n - 1)));
        Check("one view keeps its time", Crew.Pace(new[] { 461 }) == 1 && Crew.SceneSeconds(461, 1) == Crew.AutoSeconds(461));
        int[] set = { 461, 391, 623, 223, 133, 73, 460, 4, 13, 1 };
        double pace = Crew.Pace(set), all = set.Sum(n => Crew.SceneSeconds(n, pace));
        Check("a set of ten views is shown in well under a minute", all <= 45, all + " s");
        Check("every view of a set is seen", set.All(n => Crew.SceneSeconds(n, pace) >= 3));
    }

    static int Main()
    {
        Seconds();
        Layers();
        Order();
        People();
        Random();
        Console.WriteLine(_passed + "/" + (_passed + _failed) + " SwarmRebuild checks passed");
        return _failed == 0 ? 0 : 1;
    }
}
