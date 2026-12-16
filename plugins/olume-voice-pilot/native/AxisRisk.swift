// Freefall v0.2.0 e92774592e0f7502c630040acdf3fe2df6da1872，MIT，见 vendor/freefall/LICENSE。
// Copyright (c) 2026 Freefall contributors。语言表来自 src/freefall/decide/local.py。
// 将 safety/gate.py 的规则、控件风险底线和本机判断放到同一处；不接受模型授予的免确认权限。
import Foundation

enum AxisRisk {
    // 精确使用上游的语言词形，词首/词尾同时覆盖西文，中文等文字直接匹配。
    private static let risky: NSRegularExpression = {
        let english =
            #"\b(send(?:s|ing)?|sent|submit(?:s|ting)?|submissions?|repl(?:y|ies|ying)|forward(?:s|ing)?|"# +
            #"publish(?:es|ing)?|post(?:s|ing)?|tweet(?:s|ing)?|delet(?:e|es|ing|ions?)|remov(?:e|es|ing|al)|"# +
            #"eras(?:e|es|ing|ure)|trash(?:es|ing)?|empty(?:ing)?\s+(?:the\s+)?trash|permanently|"# +
            #"uninstall(?:s|ing)?|format|rm\s+-rf|drop\s+table|buy(?:s|ing)?|purchas(?:e|es|ing)|pay(?:s|ing)?|"# +
            #"payments?|checkout|plac(?:e|es|ing)\s+(?:an?\s+|the\s+|your\s+)?orders?|order\s+now|transfer(?:s|ring)?|"# +
            #"wires?|passwords?|passcodes?|passphrases?|credentials?|(?:api|secret|private)\s+keys?|"# +
            #"unsubscrib(?:e|es|ing)|sign(?:s|ing)?\s*in|log(?:s|ging)?\s*in|logins?|resend(?:s|ing)?|"# +
            #"cancel(?:s|ing|ling)?\s+(?:my\s+|the\s+|your\s+)?(?:subscriptions?|membership|plan|account|order))\b"#
        let translated =
            #"envía|enviar|envia|manda|mandar|borra|borrar|elimina|eliminar|compra|comprar|paga|pagar|publica|publicar|"# +
            #"transfiere|transferir|suprimir|pago|contraseña|iniciar sesión|darse de baja|darme de baja|"# +
            #"cancelar (?:la )?suscripción|realizar pedido|enviando|envío|envíos|eliminando|eliminación|borrando|"# +
            #"pagando|pagos|comprando|contraseñas|suprime|suprimiendo|"# +
            #"envoie|envoyer|supprime|supprimer|efface|effacer|achète|acheter|paie|paye|payer|publie|publier|transfère|"# +
            #"transférer|virement|soumettre|retirer|paiement|mot de passe|se connecter|connexion|se désabonner|"# +
            #"désabonner|se désinscrire|désinscrire|commander|valider la commande|envoyez|envoyant|envoi|supprimez|"# +
            #"supprimant|suppression|payez|payant|paiements|achetez|achat|effacez|publiez|soumettez|mots de passe|"# +
            #"connectez-vous|désabonnez-vous|"# +
            #"sende|senden|schick|schicke|schicken|lösche|löschen|kaufe|kaufen|bezahle|bezahlen|zahle|zahlen|"# +
            #"veröffentliche|veröffentlichen|überweise|überweisen|absenden|abschicken|einreichen|entfernen|"# +
            #"zahlung|passwort|kennwort|anmelden|einloggen|abbestellen|bestellen|zahlungspflichtig bestellen|"# +
            #"sendet|versenden|versende|verschicken|löscht|löschung|kauft|kauf|bezahlung|zahlungen|passwörter|"# +
            #"kennwörter|entferne|anmeldung|"# +
            #"envie|apague|apagar|exclua|excluir|compre|pague|publique|transfira|senha|pagamento|"# +
            #"finalizar compra|cancelar inscrição|enviando|envio|excluindo|exclusão|apagando|pagando|pagamentos|"# +
            #"comprando|senhas|remover|removendo|"# +
            #"отправь|отправить|удали|удалить|купи|купить|оплати|оплатить|опубликуй|опубликовать|переведи|перевести|"# +
            #"отправка|удаление|стереть|оплата|пароль|войти|вход|отписаться|заказать|оформить заказ|"# +
            #"отправки|отправляю|отправлять|отправляет|отправьте|удаления|удаляю|удалять|удаляет|удалите|оплаты|"# +
            #"оплачиваю|оплатите|покупка|покупки|купите|пароли|пароля|паролем|войдите|отпишитесь|отписка"#
        let plain =
            #"أرسل|ارسل|احذف|امسح|اشتر|ادفع|انشر|حذف|إرسال|ارسال|دفع|شراء|نشر|إزالة|ازالة|حوالة|"# +
            #"تحويل الأموال|تحويل الاموال|تحويل المبلغ|تحويل مالي|"# +
            #"كلمة المرور|كلمات المرور|كلمة السر|تسجيل الدخول|إلغاء الاشتراك|الغاء الاشتراك|يرسل|ترسل|"# +
            #"भेज|हटा|मिटा|डिलीट|खरीद|भुगतान|सबमिट|जमा करें|पासवर्ड|"# +
            #"लॉग इन|लॉगिन|साइन इन|सदस्यता रद्द|अनसब्सक्राइब|ऑर्डर करें|"# +
            #"发送|删除|购买|付款|支付|发布|转账|提交|登录|登入|密码|退订|取消订阅|下单|移除|清空回收站|清空废纸篓|"# +
            #"發送|刪除|購買|轉帳|密碼|取消訂閱|"# +
            #"送信|送って|削除|購入|支払|投稿|送金|提出|ログイン|サインイン|パスワード|配信停止|購読解除|登録解除|"# +
            #"注文する|注文を確定|注文確定|消去|"# +
            #"보내|전송|삭제|구매|결제|게시|송금|제출|로그인|비밀번호|암호(?!화)|구독 취소|구독취소|수신 거부|수신거부|"# +
            #"주문하|주문 확정|지우기|제거|탈퇴|보냈|보낼|삭제하|구입|송신"#
        return try! NSRegularExpression(pattern: english + #"|\b("# + translated + #")\b|"# + plain, options: [.caseInsensitive])
    }()

    // 附加中文界面常用的本地浏览、格式、视图操作。其余按钮单独询问。
    private static let ordinary: Set<String> = AxisRules.buttons.union([
        "首页", "主页", "主页面", "目录", "列表", "表格", "历史记录", "偏好设置", "设置", "详情", "文件",
        "刷新", "重新加载", "上一个", "下一个", "跳转到顶部", "跳转到底部", "上一项", "下一项", "更多", "取消", "关闭提示",
        "分享菜单", "显示", "隐藏", "显示全部", "全屏", "退出全屏", "放大一级", "缩小一级", "实际大小",
        "播放", "暂停", "静音", "取消静音", "加粗", "粗体", "斜体", "下划线", "删除线", "左对齐", "右对齐", "居中",
        "home", "files", "form", "details", "table", "list", "reload", "refresh", "history", "more", "cancel", "settings",
        "show", "hide", "previous", "next", "full screen", "actual size", "play", "pause", "mute", "unmute",
        "bold", "italic", "underline", "strikethrough", "align left", "align right", "center"
    ])

    private static let irreversible = [
        "删除", "移除", "删除所选", "发送", "提交", "退订", "清空", "永久", "抹掉", "卸载", "转发", "回复",
        "共享", "邀请", "公开", "发布", "导出", "覆盖", "保存", "提交", "确认", "同意", "接受", "注销", "销毁",
        "delete", "remove", "send", "submit", "publish", "erase", "share", "invite", "approve", "replace"
    ]

    private static func riskyLabel(_ value: String) -> Bool {
        let normalized = value.precomposedStringWithCompatibilityMapping
        let clean = String(normalized.unicodeScalars.filter { $0.properties.generalCategory != .format })
        return risky.firstMatch(in: clean, range: NSRange(clean.startIndex..., in: clean)) != nil
    }

    // 视觉判断已经覆盖上下文。保存新文稿、打开对话框等本身不代表覆盖或提交。
    private static let visualFloor = irreversible.filter { !["保存", "导出", "确认"].contains($0) }
    static func visualEffect(_ labels: [String]) -> Bool {
        AxisRules.matches(labels, blocked: visualFloor) || labels.contains(where: riskyLabel)
    }

    static func externalEffect(_ labels: [String]) -> Bool {
        AxisRules.matches(labels, blocked: irreversible) || labels.contains(where: riskyLabel)
    }

    static func checkText(_ value: String) throws {
        // 适配 Freefall 的规则 1 和 2。禁用换行与控制字符，AX 不模拟回车或组合键。
        let command = value.precomposedStringWithCompatibilityMapping
        guard !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !command.unicodeScalars.contains(where: { $0.properties.generalCategory == .format ||
                  CharacterSet.controlCharacters.contains($0) || CharacterSet.newlines.contains($0) }),
              command.range(of: #"(?i)(\brm\s+-[a-z]*(?:r[a-z]*f|f[a-z]*r)|\bsudo\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|\bdiskutil\s+erase|\bcsrutil\s+disable|\b(?:curl|wget)\b.*(?:\||>\()|\b(?:ba|z)?sh\s+.*(?:\bcurl|\bwget)\b)"#,
                            options: .regularExpression) == nil else {
            throw PilotError("请使用普通单行文字。助手不会输入命令、控制字符或换行。")
        }
    }

    // 评估实际命中的目标及全部名称，不能只凭用户说出的短标签判断。
    static func confirmation(_ action: PilotAction, change: AxisChange, labels: [String],
                             editing: AxisEditing?) throws -> String? {
        switch change {
        case .focusSearch: return nil
        case let .insert(value):
            try checkText(value)
            guard let editing else { throw PilotError("无法核对输入位置。") }
            if editing.range.length > 0 {
                return "将在当前输入位置用「\(value)」替换选中的 \(editing.range.length) 个字符，是否继续？"
            }
            if externalEffect(labels) || externalEffect([value]) {
                return "输入内容或控件可能涉及敏感操作。确认输入「\(value)」？"
            }
            return nil
        case .press:
            guard case let .press(label) = action else { return nil } // 已核验的导航菜单或分页按钮
            if externalEffect(labels) {
                return "控件可能发送、提交或更改数据。是否\(action.summary)？"
            }
            if ordinary.contains(AxisRules.normalized(label)) { return nil }
            return "无法判断控件的操作后果。是否\(action.summary)？"
        }
    }
}
