@main struct Cities {
    static func main() {
        for query in ["上海", "上海。", "  上海！ ", "「上海」", "， 上海…", "“上海。”", "上海."] {
            precondition(City.matching(query).map(\.name) == ["上海"], query)
        }
        for query in ["", " \n ", "，。！？"] {
            precondition(City.matching(query).count == City.all.count, query)
        }
        precondition(City.matching("西湖？").map(\.name) == ["杭州"])
        precondition(City.matching("外白渡桥，").map(\.name) == ["上海"])
        precondition(City.matching("上，海。").isEmpty)
        precondition(City.matching("不存在的城市。").isEmpty)
        print("Cities OK")
    }
}
