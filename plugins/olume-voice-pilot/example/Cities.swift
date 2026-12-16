import Foundation

struct City {
    let name: String
    let landmark: String
    let walk: String

    init(_ name: String, _ landmark: String, _ walk: String) {
        self.name = name
        self.landmark = landmark
        self.walk = walk
    }

    static let all = [
        City("上海", "外滩", "沿黄浦江走到外白渡桥，看看苏州河汇入黄浦江的地方。"),
        City("北京", "什刹海", "从银锭桥向西沿后海散步，晴天可以远眺西山。"),
        City("杭州", "西湖", "从断桥踏上白堤，穿过锦带桥，走向孤山。"),
        City("苏州", "平江路", "沿平江河慢走，拐进小巷，找一座石桥听一会儿水声。"),
        City("广州", "沙面", "沿沙面大街走过一排老建筑，再到南面的江边看船。"),
        City("成都", "浣花溪", "走出杜甫草堂，沿浣花溪公园的林荫小路看竹影。"),
        City("重庆", "山城巷", "顺着石阶穿过山城巷，在临江的步道上看看长江。"),
        City("南京", "秦淮河", "从夫子庙旁的文德桥出发，沿秦淮河寻找乌衣巷。"),
        City("西安", "城墙", "从永宁门登上城墙，向东走一段，看看城内的屋顶。"),
        City("武汉", "汉口江滩", "从江汉关走向江滩，沿岸看长江上的轮渡往返。"),
        City("厦门", "鼓浪屿", "从三丘田码头往岛内走，沿坡道穿过老别墅和小花园。"),
        City("青岛", "八大关", "沿居庸关路看树影，再走到第二海水浴场听海。")
    ]

    static func matching(_ input: String) -> [City] {
        // 听写可能自动补上标点，只在搜索比较时忽略两端的标点和空白。
        let query = input.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
        guard !query.isEmpty else { return all }
        return all.filter { [$0.name, $0.landmark, $0.walk].contains { $0.localizedStandardContains(query) } }
    }
}
