pub mod app;
pub mod core;
pub mod eda;
pub mod engine;
pub mod execution;
pub mod tests;

#[cfg(test)]
#[global_allocator]
static TEST_ALLOCATOR: execution::StreamingAllocator = execution::StreamingAllocator;
