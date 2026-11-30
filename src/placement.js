'use strict';

function bounds({ area, game, position, size }) {
  let x = position.appPos?.x ?? area.x + area.width - size - 24;
  let y = position.appPos?.y ?? area.y + 58;
  if (game) {
    const edge = Object.hasOwn(position, 'dock') ? position.dock : 'right';
    const gap = position.m ?? 14;
    x = edge === 'right' ? game.x + game.width - size - gap : edge === 'left' ? game.x + gap
      : game.x + game.width * (position.cx ?? 0.5) - size / 2;
    y = edge === 'bottom' ? game.y + game.height - size - gap : edge === 'top' ? game.y + gap
      : game.y + game.height * (position.fy ?? 0.07);
  }
  return {
    x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - size))),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - size))),
    width: size,
    height: size,
  };
}

function horizontalDock({ dock, scenarioDockSide }) {
  if (dock === 'left' || dock === 'right') return dock;
  return scenarioDockSide === 'left' ? 'left' : 'right';
}

function scenarioBounds({ area, widget, side, maxWidth, zoom = 1 }) {
  const overlap = Math.round(9 * zoom);
  const edge = side === 'left' ? widget.x + overlap : widget.x + widget.width - overlap;
  const space = side === 'left' ? edge - area.x : area.x + area.width - edge;
  const width = Math.min(Math.round(maxWidth * zoom), space);
  if (width <= 0) return null;
  return { x: side === 'left' ? edge - width : edge, y: widget.y, width, height: widget.height };
}

module.exports = { bounds, horizontalDock, scenarioBounds };
