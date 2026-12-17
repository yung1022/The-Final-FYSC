export default {
  async fetch(request, env, ctx) {
    return new Response(JSON.stringify({ status: "Worker is live!" }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  },
};
