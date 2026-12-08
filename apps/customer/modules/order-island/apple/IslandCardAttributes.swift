import ActivityKit
import Foundation

// A general card for the Dynamic Island and the Lock Screen (8 Dec 2026). Everything it shows —
// the words, the symbol, the buttons and what each button does — is data the app sends from
// JavaScript, so a new kind of card, or a change to an existing one, needs no new iPhone build.
// Its first user is the meal-time reminder (src/lib/mealIsland.js). The "tomorrow's order" card
// keeps its own type (OrderIslandAttributes): it handles money and stays exactly as it was.
//
// Like OrderIslandAttributes this file is compiled into THREE places: this pod (which starts the
// card), the app itself and the FooduciaIsland widget extension (which draws it and runs its
// buttons). plugins/with-order-island.js copies it to the last two at prebuild, so this is the only
// copy to edit. ActivityKit matches the three by the type's name: do not rename it on one side.
//
// Changing the FIELDS below needs a new build, and a card started by an older build must still
// decode: only ever add optional fields.

@available(iOS 16.2, *)
public struct IslandCardAttributes: ActivityAttributes {
  public struct Button: Codable, Hashable {
    public var label: String
    /// "primary" (filled) or anything else (quiet).
    public var style: String
    /// "answer": noted on the phone for the app, and the card goes. "open": opens the app.
    public var action: String
    /// For "answer": what was answered ("had"). For "open": a route inside the app.
    public var value: String
    /// SF Symbol shown beside the label, if any.
    public var icon: String?
    /// For "answer": the line the card shows for a moment afterwards ("Logged as planned").
    public var done: String?

    public init(
      label: String, style: String, action: String, value: String, icon: String?, done: String?
    ) {
      self.label = label
      self.style = style
      self.action = action
      self.value = value
      self.icon = icon
      self.done = done
    }
  }

  public struct ContentState: Codable, Hashable {
    /// Small line above the headline: "Dinner time"
    public var title: String
    /// The headline: "Tomato Coriander Soup"
    public var body: String
    /// Small line beside the headline: "about 154 kcal"
    public var detail: String?
    /// The few letters in the collapsed island: "Dinner"
    public var pill: String
    /// SF Symbol name. One that does not exist on this iOS is replaced by a bell.
    public var symbol: String
    /// A clock time shown at the top right, milliseconds since 1970 (the meal's time).
    public var timeMs: Double?
    /// At most three are drawn.
    public var buttons: [Button]
    /// Shown under the answer's own line once an answer has been given.
    public var afterAnswer: String?
    /// The value of the answer given on the card, once there is one.
    public var answered: String?
    /// The only button once the card is old.
    public var staleButton: Button?
    /// Where a tap on the card itself goes: a route inside the app.
    public var tapRoute: String?
    /// After this the card is old, milliseconds since 1970.
    public var endsAtMs: Double
    /// A plain notification with this identifier is answered by answering the card.
    public var clearsNotification: String?
    /// Random, made by the app. Links and answers carry it back, so the app can tell they came
    /// from the card it put up.
    public var token: String

    public init(
      title: String, body: String, detail: String?, pill: String, symbol: String, timeMs: Double?,
      buttons: [Button], afterAnswer: String?, answered: String?, staleButton: Button?,
      tapRoute: String?, endsAtMs: Double, clearsNotification: String?, token: String
    ) {
      self.title = title
      self.body = body
      self.detail = detail
      self.pill = pill
      self.symbol = symbol
      self.timeMs = timeMs
      self.buttons = buttons
      self.afterAnswer = afterAnswer
      self.answered = answered
      self.staleButton = staleButton
      self.tapRoute = tapRoute
      self.endsAtMs = endsAtMs
      self.clearsNotification = clearsNotification
      self.token = token
    }

    public var endsAt: Date { Date(timeIntervalSince1970: endsAtMs / 1000) }
  }

  /// What sort of card this is: "meal". The app routes answers by it.
  public var kind: String
  /// Which one: "2026-12-08_dinner".
  public var id: String
  /// What the app put on the card, as one string, so it can tell whether a card is out of date.
  public var sig: String

  public init(kind: String, id: String, sig: String) {
    self.kind = kind
    self.id = id
    self.sig = sig
  }
}

/// Answers given on cards, waiting for the app to act on them. Kept by the app itself: the buttons
/// run in the app's process (LiveActivityIntent), so no shared container is needed. Nothing is sent
/// anywhere from here.
public enum IslandCardAnswers {
  static let key = "islandCard.answers"

  public static func add(kind: String, id: String, value: String, token: String) {
    var all = UserDefaults.standard.array(forKey: key) as? [[String: Any]] ?? []
    all.append([
      "kind": kind, "id": id, "value": value, "token": token,
      "at": Date().timeIntervalSince1970 * 1000,
    ])
    UserDefaults.standard.set(Array(all.suffix(40)), forKey: key)
  }

  public static func take() -> [[String: Any]] {
    let all = UserDefaults.standard.array(forKey: key) as? [[String: Any]] ?? []
    UserDefaults.standard.removeObject(forKey: key)
    return all
  }
}

/// Cards that have already drawn attention to themselves once (opened by the system at their set
/// time, or opened by us when the app was left). Asking twice is nagging.
public enum IslandCardPopped {
  static let key = "islandCard.popped"

  public static func has(_ id: String) -> Bool {
    (UserDefaults.standard.stringArray(forKey: key) ?? []).contains(id)
  }

  public static func add(_ id: String) {
    let all = (UserDefaults.standard.stringArray(forKey: key) ?? []) + [id]
    UserDefaults.standard.set(Array(all.suffix(40)), forKey: key)
  }
}
