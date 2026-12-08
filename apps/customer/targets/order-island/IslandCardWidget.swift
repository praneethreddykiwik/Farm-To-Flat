import ActivityKit
import AppIntents
import SwiftUI
import UIKit
import WidgetKit

// The general card in the Dynamic Island and on the Lock Screen. It draws whatever the app put in
// IslandCardAttributes.ContentState and decides nothing itself. Same colours and shapes as the
// order card (OrderIslandWidget.swift); the two can be up together.

private enum Brand {
  static let night = Color(red: 11 / 255, green: 21 / 255, blue: 16 / 255)
  static let sprout = Color(red: 205 / 255, green: 245 / 255, blue: 106 / 255)
  static let ink = Color(red: 14 / 255, green: 27 / 255, blue: 20 / 255)
  static let paper = Color(red: 243 / 255, green: 245 / 255, blue: 239 / 255)
  static let quiet = Color.white.opacity(0.58)
  static let pill = Color.white.opacity(0.13)
}

private typealias Ctx = ActivityViewContext<IslandCardAttributes>
private typealias CardButton = IslandCardAttributes.Button

/// Every link from a card goes into the app, to one screen (app/island.js), which checks the route
/// against its own short list before going anywhere. Never an outside address.
private func link(_ ctx: Ctx, _ route: String?) -> URL {
  var c = URLComponents()
  c.scheme = "f2f"
  c.host = "island"
  var q = [
    URLQueryItem(name: "kind", value: ctx.attributes.kind),
    URLQueryItem(name: "id", value: ctx.attributes.id),
    URLQueryItem(name: "k", value: ctx.state.token),
  ]
  if let route, !route.isEmpty { q.append(URLQueryItem(name: "to", value: packed(route))) }
  c.queryItems = q
  return c.url ?? URL(string: "f2f://island")!
}

/// A route has its own "?", "&" and "=", and a link is decoded once on its way into the app, which
/// cut everything after the first "&" off ("Snap my plate" opened the tracker and nothing else).
/// So it travels as base64url: letters, digits, "-" and "_" only. Read back in lib/islandCard.js.
private func packed(_ route: String) -> String {
  Data(route.utf8).base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}

private func isOld(_ ctx: Ctx) -> Bool { ctx.isStale || ctx.state.endsAt <= .now }

/// A symbol name from the app, or a bell if this iOS has no symbol by that name.
private func symbol(_ name: String?) -> String {
  guard let name, !name.isEmpty, UIImage(systemName: name) != nil else { return "bell.fill" }
  return name
}

struct IslandCardWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: IslandCardAttributes.self) { ctx in
      // Lock Screen, and the banner on iPhones without a Dynamic Island.
      VStack(spacing: 10) {
        HStack(spacing: 0) {
          BrandRow()
          Spacer(minLength: 8)
          CardClock(ctx: ctx)
        }
        CardBody(ctx: ctx)
      }
      .padding(16)
      .activityBackgroundTint(Brand.night)
      .activitySystemActionForegroundColor(Brand.paper)
      .widgetURL(link(ctx, ctx.state.tapRoute))
    } dynamicIsland: { ctx in
      DynamicIsland {
        // The badge alone beside the camera: with the name too the side region cut it to "Foodu…",
        // and a header line of its own pushed the buttons off the bottom. The Lock Screen keeps the name.
        DynamicIslandExpandedRegion(.leading) {
          Badge(size: 28).padding(.leading, 8).padding(.top, 2)
        }
        DynamicIslandExpandedRegion(.trailing) {
          CardClock(ctx: ctx).padding(.trailing, 8).padding(.top, 8)
        }
        DynamicIslandExpandedRegion(.bottom) {
          CardBody(ctx: ctx, compact: true).padding(.horizontal, 8).padding(.top, 6)
        }
      } compactLeading: {
        Badge(size: 22).padding(.leading, 2)
      } compactTrailing: {
        HStack(spacing: 4) {
          Image(systemName: ctx.state.answered == nil ? symbol(ctx.state.symbol) : "checkmark")
            .font(.system(size: 12, weight: .semibold))
          Text(ctx.state.pill).font(.system(size: 14, weight: .semibold, design: .rounded))
            .lineLimit(1)
        }
        .foregroundStyle(isOld(ctx) ? Brand.quiet : Brand.sprout)
        .frame(maxWidth: 110, alignment: .trailing)
      } minimal: {
        Image(systemName: symbol(ctx.state.symbol)).font(.system(size: 13, weight: .semibold))
          .foregroundStyle(Brand.sprout)
          .accessibilityLabel(ctx.state.title)
      }
      .keylineTint(Brand.sprout)
      .widgetURL(link(ctx, ctx.state.tapRoute))
    }
  }
}

/// The leaf on a light round badge: the logo's dark greens disappear straight on the black island.
private struct Badge: View {
  var size: CGFloat
  var body: some View {
    Image("Mark").resizable().scaledToFit()
      .frame(height: size * 0.62)
      .frame(width: size, height: size)
      .background(Brand.paper, in: Circle())
      .accessibilityLabel("Fooducia")
  }
}

private struct BrandRow: View {
  var body: some View {
    HStack(spacing: 8) {
      Badge(size: 24)
      Text("Fooducia").font(.system(size: 15, weight: .semibold)).foregroundStyle(Brand.paper)
    }
  }
}

/// The card's symbol and, when the app gave one, a clock time: "8:30 PM".
private struct CardClock: View {
  var ctx: Ctx
  var body: some View {
    HStack(spacing: 5) {
      Image(systemName: symbol(ctx.state.symbol)).font(.system(size: 12, weight: .medium))
      if let ms = ctx.state.timeMs {
        Text(Date(timeIntervalSince1970: ms / 1000), style: .time).monospacedDigit()
      }
    }
    .font(.system(size: 13, weight: .medium))
    .foregroundStyle(Brand.quiet)
    .accessibilityElement(children: .combine)
  }
}

private struct CardBody: View {
  var ctx: Ctx
  /// The island is at most 160 points tall; the Lock Screen has room for larger type.
  var compact = false
  private var s: IslandCardAttributes.ContentState { ctx.state }

  private var subtitle: String {
    guard s.answered == nil, let d = s.detail, !d.isEmpty else { return s.title }
    return "\(s.title) · \(d)"
  }

  /// The button that was pressed, once an answer has been given.
  private var pressed: CardButton? {
    guard let v = s.answered else { return nil }
    return s.buttons.first { $0.action == "answer" && $0.value == v }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: compact ? 9 : 14) {
      // The small line carries the detail ("about 674 kcal") so the headline has the whole width.
      VStack(alignment: .leading, spacing: 2) {
        Text(subtitle).font(.system(size: compact ? 12 : 13, weight: .medium))
          .foregroundStyle(Brand.quiet)
          .lineLimit(1)
        Text(s.answered == nil ? s.body : (pressed?.done ?? "Noted"))
          .font(.system(size: compact ? 18 : 22, weight: .semibold))
          .foregroundStyle(Brand.paper)
          .lineLimit(1)
          .minimumScaleFactor(0.75)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      buttons
    }
  }

  @ViewBuilder private var buttons: some View {
    if s.answered != nil {
      Text(s.afterAnswer ?? "")
        .font(.system(size: 13)).foregroundStyle(Brand.quiet)
        .frame(maxWidth: .infinity, minHeight: compact ? 38 : 46, alignment: .leading)
    } else if isOld(ctx) {
      if let b = s.staleButton {
        Link(destination: link(ctx, b.value)) { pill(b, wide: true) }
      }
    } else if !s.buttons.isEmpty {
      let shown = Array(s.buttons.prefix(3))
      HStack(spacing: 10) {
        ForEach(Array(shown.enumerated()), id: \.offset) { _, b in
          if b.action == "answer" {
            Button(
              intent: IslandCardAnswerIntent(
                kind: ctx.attributes.kind, id: ctx.attributes.id, value: b.value)
            ) { pill(b, wide: shown.count == 1 || b.style != "primary") }
            .buttonStyle(.plain)
          } else {
            Link(destination: link(ctx, b.value)) {
              pill(b, wide: shown.count == 1 || b.style != "primary")
            }
          }
        }
      }
    }
  }

  /// A filled button keeps the width its words need; the quiet ones share what is left.
  private func pill(_ b: CardButton, wide: Bool) -> some View {
    let primary = b.style == "primary"
    return HStack(spacing: 6) {
      if let icon = b.icon, !icon.isEmpty {
        Image(systemName: symbol(icon)).font(.system(size: 12, weight: .bold))
      }
      Text(b.label).lineLimit(1).minimumScaleFactor(0.75)
    }
    .font(.system(size: compact ? 14 : 15, weight: .semibold))
    .foregroundStyle(primary ? Brand.ink : Brand.paper)
    .padding(.horizontal, wide ? 8 : 16)
    .frame(maxWidth: wide ? .infinity : nil, minHeight: compact ? 36 : 46)
    .fixedSize(horizontal: !wide, vertical: false)
    .background(primary ? Brand.sprout : Brand.pill, in: Capsule())
    .contentShape(Capsule())
  }
}
