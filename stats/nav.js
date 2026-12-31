/*
 * Shared collapsible left navigation for all FYSC pages.
 * Include <link rel="stylesheet" href="/stats/nav.css"> and
 * <script src="/stats/nav.js"></script> on every page.
 */
(function () {
  var NAV_ITEMS = [
    { href: "/stats/global.html", label: "Global" },
    { href: "/stats/users.html", label: "Users" },
    { href: "/stats/odometer.html", label: "User odometer" },
    { href: "/stats/elo.html", label: "Elo" },
    { href: "/stats/hourly-gain.html", label: "Hourly gain" },
    { href: "/stats/daily-gain.html", label: "Daily gain" },
    { href: "/stats/fastest-growth.html", label: "Fastest growth" },
    { href: "/stats/traffic.html", label: "Traffic" },
    { href: "/stats/nationality.html", label: "Nationalities" },
    { href: "/stats/weather.html", label: "Weather" },
    { href: "/stats/battles.html", label: "Battles" },
    { href: "/stats/daily-fysc.html", label: "Daily FYSC" },
    { href: "/stats/daily-fysc-admin.html", label: "Admin" },
    { href: "/connect/", label: "Connect" },
  ];
  var STORAGE_KEY = "fysc_sidebar_hidden";

  function currentPath() {
    var p = window.location.pathname.replace(/\/+$/, "");
    return p || "/";
  }

  function isCurrent(href) {
    var target = href.replace(/\/+$/, "");
    var here = currentPath();
    if (target === here) return true;
    // /stats/odometer.html is also the "user stats" page.
    if (target === "/stats/odometer.html" && here === "/stats/user")
      return true;
    if (here.indexOf(target + "/") === 0) return true;
    return false;
  }

  function build() {
    if (document.getElementById("fysc-sidebar")) return;

    var sidebar = document.createElement("aside");
    sidebar.id = "fysc-sidebar";
    sidebar.setAttribute("aria-label", "Site navigation");

    var brand = document.createElement("a");
    brand.className = "fysc-brand";
    brand.href = "/stats";
    brand.textContent = "FYSC";
    sidebar.appendChild(brand);

    NAV_ITEMS.forEach(function (item) {
      var a = document.createElement("a");
      a.href = item.href;
      a.textContent = item.label;
      if (isCurrent(item.href)) a.classList.add("is-current");
      sidebar.appendChild(a);
    });

    var toggle = document.createElement("button");
    toggle.id = "fysc-sidebar-toggle";
    toggle.type = "button";
    toggle.setAttribute("aria-label", "Toggle navigation");
    toggle.innerHTML = "&#9776;";
    toggle.addEventListener("click", function () {
      var hidden = sidebar.classList.toggle("is-hidden");
      document.body.classList.toggle("fysc-sidebar-hidden", hidden);
      toggle.classList.toggle("is-shifted", !hidden);
      try {
        window.localStorage.setItem(STORAGE_KEY, hidden ? "1" : "0");
      } catch (_) {}
    });

    document.body.classList.add("fysc-has-sidebar");
    document.body.appendChild(sidebar);
    document.body.appendChild(toggle);

    var storedHidden = "0";
    try {
      storedHidden = window.localStorage.getItem(STORAGE_KEY) || "0";
    } catch (_) {}
    if (storedHidden === "1") {
      sidebar.classList.add("is-hidden");
      document.body.classList.add("fysc-sidebar-hidden");
    } else {
      toggle.classList.add("is-shifted");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", build);
  } else {
    build();
  }
})();
