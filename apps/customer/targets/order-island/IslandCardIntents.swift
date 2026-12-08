import ActivityKit
import AppIntents
import Foundation
import UserNotifications

// The one button that stays inside a general card: an answer. Compiled into the app AND the widget
// extension; because it is a LiveActivityIntent, iOS runs perform() in the app's own process. It
// only notes the answer for the app (which acts on it the next time it runs) and takes the card
// away. It never orders, pays or sends anything. A card's other buttons are links into the app.

@available(iOS 17.0, *)
struct IslandCardAnswerIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "Answer a Fooducia card"
  static var isDiscoverable: Bool = false

  @Parameter(title: "Kind") var kind: String
  @Parameter(title: "Card") var id: String
  @Parameter(title: "Answer") var value: String
  init() {}
  init(kind: String, id: String, value: String) {
    self.kind = kind
    self.id = id
    self.value = value
  }

  func perform() async throws -> some IntentResult {
    let mine = Activity<IslandCardAttributes>.activities.filter {
      $0.attributes.kind == kind && $0.attributes.id == id
    }
    // A press on a card that is already gone, or already answered, must not count twice. And only
    // an answer the card really offers is taken.
    guard
      let card = mine.first(where: { $0.content.state.answered == nil }),
      card.content.state.buttons.contains(where: { $0.action == "answer" && $0.value == value })
    else { return .result() }
    IslandCardAnswers.add(kind: kind, id: id, value: value, token: card.content.state.token)
    for a in mine {
      var s = a.content.state
      s.answered = value
      await a.update(ActivityContent(state: s, staleDate: nil))
    }
    // The plain notification for the same thing, waiting or showing, is answered too.
    if let note = card.content.state.clearsNotification, !note.isEmpty {
      let center = UNUserNotificationCenter.current()
      center.removePendingNotificationRequests(withIdentifiers: [note])
      center.removeDeliveredNotifications(withIdentifiers: [note])
    }
    try? await Task.sleep(nanoseconds: 2_500_000_000)
    for a in mine { await a.end(nil, dismissalPolicy: .immediate) }
    return .result()
  }
}
